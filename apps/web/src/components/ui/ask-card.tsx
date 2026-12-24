import type { ReactNode } from "react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

/**
 * A decision the agent has put to the user: the question, and its choices as
 * buttons when it gave any. Once the conversation has moved on, leave
 * `onAnswer` out: the choices are then no longer offered, and the card stays
 * as a record of what was asked. A question asked as a form puts the form in
 * `children`, drawn under the question.
 */
function AskCard({
  question,
  options = [],
  onAnswer,
  eyebrow = "Needs your decision",
  className,
  children,
}: {
  question: string
  options?: string[]
  onAnswer?: (option: string) => void
  eyebrow?: string
  className?: string
  children?: ReactNode
}) {
  return (
    <div data-slot="ask-card" className={cn("glass-panel rounded-md px-3.5 py-3", className)}>
      <p className="text-[11.5px] text-status-interrupted">{eyebrow}</p>
      <p className="mt-1 text-[14px] leading-relaxed whitespace-pre-wrap">{question}</p>
      {children}
      {options.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option}
              variant="ghost"
              disabled={!onAnswer}
              onClick={() => onAnswer?.(option)}
              className="glass-chosen h-7 shrink rounded-sm border-0 px-2.5 text-[12.5px] font-normal whitespace-normal select-auto text-foreground/90 active:not-aria-[haspopup]:translate-y-0 transition-colors hover:bg-foreground/[0.12] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring dark:hover:bg-foreground/[0.12]"
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

export { AskCard }
