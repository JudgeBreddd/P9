import * as React from "react"
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

export type GoalStep = {
  id: string
  label: string
  done: boolean
  // A worker's line (P9's front chat): what it needs from the user (an amber dot), and its PR.
  needs?: string
  link?: string
}

export function GoalBar({
  title,
  label = "Goal",
  steps,
  defaultOpen = false,
  onOpenPlan,
  actions,
  className,
}: {
  title: string
  label?: string
  steps: GoalStep[]
  defaultOpen?: boolean
  onOpenPlan?: () => void
  actions?: React.ReactNode
  className?: string
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  const doneCount = steps.filter((s) => s.done).length
  const allDone = steps.length > 0 && doneCount === steps.length
  const needs = steps.some((s) => !s.done && s.needs)

  return (
    <div
      data-slot="goal-bar"
      className={cn(
        "rounded-xl border border-border bg-panel/95 text-[12.5px] transition-colors",
        open && "border-input",
        className
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-9 w-full items-center justify-between gap-2 rounded-xl px-3 text-left font-normal hover:bg-accent/50"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn("size-2 shrink-0 rounded-full", needs ? "bg-status-interrupted" : allDone ? "bg-success" : "bg-ring")}
            aria-hidden="true"
          />
          <span className="truncate text-foreground">
            <span className="font-medium text-muted-foreground">{label}:</span> {title}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground tabular-nums">
          {label === "Goal" && (
            <span>
              Plan {doneCount}/{steps.length}
            </span>
          )}
          {open ? (
            <ChevronDownIcon className="size-3.5" />
          ) : (
            <ChevronRightIcon className="size-3.5" />
          )}
        </span>
      </Button>
      {open && (
        <div data-slot="goal-bar-open" className="flex max-h-[calc(var(--vvh,100dvh)*0.4)] flex-col gap-1 overflow-y-auto border-t border-border px-3 py-2">
          {/* "Plan" is the live store's stand-in title for a plan with no stated goal: nothing to repeat */}
          {title !== "Plan" && label === "Goal" && <p className="mb-1 break-words text-foreground">{title}</p>}
          {steps.length === 0 && <p className="text-[12px] text-muted-foreground">No plan yet</p>}
          {steps.map((step) => (
            <div key={step.id} className="flex items-center gap-2 text-[12px]">
              {step.done ? (
                <CheckIcon className="size-3.5 shrink-0 text-success" />
              ) : step.needs ? (
                <span className="size-2 shrink-0 rounded-full bg-status-interrupted" aria-hidden="true" />
              ) : (
                <span className="size-2 shrink-0 rounded-full border border-ring" aria-hidden="true" />
              )}
              <span
                className={cn(
                  "min-w-0 break-words",
                  step.done ? "text-muted-foreground line-through" : "text-foreground"
                )}
              >
                {step.label}
                {!step.done && step.needs && <span data-slot="goal-step-needs" className="text-status-interrupted"> · needs you: {step.needs}</span>}
                {step.link && (
                  <a data-slot="goal-step-link" href={step.link} target="_blank" rel="noreferrer" className="ml-1 text-muted-foreground underline underline-offset-2 hover:text-foreground">
                    PR
                  </a>
                )}
              </span>
            </div>
          ))}
          {/* Inside the open bar, so the closed bar's line keeps room for the agent's goal buttons on a phone; `actions`
              (those buttons, small) share this row while the bar is open. */}
          {(onOpenPlan || actions) && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {onOpenPlan && (
                <Button type="button" variant="outline" size="xs" data-slot="goal-bar-plan" title="Open the plan to comment on it" onClick={onOpenPlan}>
                  Open plan
                </Button>
              )}
              {actions}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
