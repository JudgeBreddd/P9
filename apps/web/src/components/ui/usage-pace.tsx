import type * as React from "react"

import { cn } from "@/lib/utils"

export type PaceWindow = {
  id: string
  label: string
  usedPercent: number
  pacePercent: number
  status: "under" | "on" | "over"
}

export function UsagePace({
  contextPercent,
  windows,
  cache,
  className,
}: {
  /** Left out when the card hides its Context section. */
  contextPercent?: number
  windows: PaceWindow[]
  /** Drawn beside Context in the header: the chat's cache clock, where the screen has one. */
  cache?: React.ReactNode
  className?: string
}) {
  return (
    <div data-slot="usage-pace" className={cn("flex flex-col gap-2.5", className)}>
      <div className="flex items-center justify-between text-[11px] tracking-[0.06em]">
        <span className="font-medium uppercase text-muted-foreground">Usage &amp; Pace</span>
        <span className="flex items-center gap-2.5">
          {cache}
          {contextPercent !== undefined && <span className="font-medium text-ring tabular-nums">Context {contextPercent}%</span>}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {windows.map((w) => {
          const clampedUsed = Math.max(0, Math.min(100, w.usedPercent))
          const clampedPace = Math.max(2, Math.min(98, w.pacePercent))
          const isOver = w.status === "over"
          return (
            <div key={w.id} className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted-foreground">{w.label}</span>
                <span
                  className={cn(
                    "font-medium tabular-nums",
                    isOver ? "text-status-interrupted" : "text-success"
                  )}
                >
                  {clampedUsed}% · {w.status}
                </span>
              </div>
              <div className="relative h-1.5 w-full rounded-full bg-secondary">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width] duration-300",
                    isOver ? "bg-status-interrupted" : "bg-success"
                  )}
                  style={{ width: `${clampedUsed}%` }}
                />
                <span
                  aria-hidden="true"
                  title={`Even pace: ${clampedPace}%`}
                  className="pointer-events-none absolute -top-0.5 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-primary"
                  style={{ left: `${clampedPace}%` }}
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
