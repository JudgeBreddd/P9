import { ExternalLinkIcon, PencilIcon, PlayIcon, PlusIcon, SquareIcon, TerminalIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"

export type MacroItem = {
  id: string
  title: string
  shortcut: string
  running?: boolean
  elapsed?: string
  /** Replaces "Running" while it runs (Starting, Stopping). */
  state?: string
  /** A line under an idle row: the last run's end, or a warning when warn is set. */
  note?: string
  warn?: boolean
  /** Its preview address: the row gets an Open preview button when onPreview is given. */
  url?: string
  /** It has a run: the row gets an Output button when onOutput is given. */
  output?: boolean
}

export function MacroCard({
  macros,
  onRun,
  onStop,
  onNew,
  onEdit,
  onPreview,
  onOutput,
  sessionLabel,
  artifactCount,
  onOpenSession,
  onOpenArtifacts,
  askCount,
  onOpenAsks,
  className,
}: {
  /** Left out when the card hides its Macros section; the Session and Artifacts buttons can still show. */
  macros?: MacroItem[]
  onRun: (id: string) => void
  onStop: (id: string) => void
  onNew?: () => void
  /** A row's edit button (hover or focus): the macro form for that macro. Left out: no edit button. */
  onEdit?: (id: string) => void
  /** A row with a preview address: its Open preview button opens the Preview panel on it. */
  onPreview?: (id: string) => void
  /** A row with a run: its Output button shows the running run's terminal, or the end of the last run's output. */
  onOutput?: (id: string) => void
  sessionLabel?: string
  artifactCount?: number
  onOpenSession?: () => void
  onOpenArtifacts?: () => void
  /** This chat's open Asks: the Asks (N) button, left out at 0. */
  askCount?: number
  onOpenAsks?: () => void
  className?: string
}) {
  return (
    <div data-slot="macro-card" className={cn("flex flex-col gap-2.5", className)}>
      {macros && (<>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
          Macros
        </span>
        {onNew && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onNew}
            className="h-6 gap-1 rounded-md border-border bg-card px-2 text-[11.5px] text-muted-foreground hover:border-ring/60 hover:text-foreground"
          >
            <PlusIcon className="size-3" />
            New
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        {macros.map((macro) => (
          <div
            key={macro.id}
            data-macro-id={macro.id}
            data-running={macro.running ? "true" : "false"}
            className={cn(
              "group/macro flex min-h-11 items-center gap-2 rounded-xl border px-2.5 py-2 transition-colors",
              macro.running
                ? "border-ring bg-accent"
                : "border-border bg-card hover:border-input hover:bg-accent/60"
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => { if (!macro.running) onRun(macro.id) }}
              className="h-auto min-w-0 flex-1 justify-start gap-2 px-0 py-0 text-left hover:bg-transparent"
            >
              {macro.running ? (
                <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
              ) : (
                <PlayIcon className="size-3 shrink-0 fill-current text-muted-foreground" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-medium text-foreground">
                  {macro.title}
                </span>
                {macro.running && (
                  <span className="text-[11px] text-success tabular-nums">
                    {macro.state ?? "Running"} · {macro.elapsed ?? "0s"}
                  </span>
                )}
                {!macro.running && macro.note && (
                  <span className={cn("truncate text-[11px]", macro.warn ? "text-destructive" : "text-muted-foreground")}>
                    {macro.note}
                  </span>
                )}
              </span>
            </Button>
            {onPreview && macro.url && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Open preview of ${macro.title}`}
                title={`Open preview: ${macro.url}`}
                data-slot="macro-preview"
                onClick={() => onPreview(macro.id)}
                className="size-6 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
              >
                <ExternalLinkIcon className="size-3" />
              </Button>
            )}
            {onOutput && macro.output && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Output of ${macro.title}`}
                title={macro.running ? "Watch it run" : "Its last run's output"}
                data-slot="macro-output"
                onClick={() => onOutput(macro.id)}
                className="size-6 shrink-0 rounded-md text-muted-foreground hover:text-foreground"
              >
                <TerminalIcon className="size-3" />
              </Button>
            )}
            {onEdit && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Edit ${macro.title}`}
                data-slot="macro-edit"
                onClick={() => onEdit(macro.id)}
                className="size-6 shrink-0 rounded-md text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/macro:opacity-100"
              >
                <PencilIcon className="size-3" />
              </Button>
            )}
            {macro.running ? (
              <Button
                type="button"
                variant="destructive"
                size="icon-xs"
                aria-label={`Stop ${macro.title}`}
                onClick={() => onStop(macro.id)}
                className="size-6 shrink-0 rounded-md"
              >
                <SquareIcon className="size-2.5 fill-current" />
              </Button>
            ) : macro.shortcut ? (
              <Kbd className="shrink-0 bg-secondary px-1.5 text-[11px] text-muted-foreground">
                {macro.shortcut}
              </Kbd>
            ) : null}
          </div>
        ))}
      </div>
      </>)}

      {(sessionLabel || artifactCount !== undefined || !!askCount) && (
        <div className={cn("grid gap-1.5 pt-1", [sessionLabel, artifactCount !== undefined, !!askCount].filter(Boolean).length > 1 && "grid-cols-2")}>
          {sessionLabel && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenSession}
              disabled={!onOpenSession}
              className="h-8 justify-center truncate rounded-lg border-border bg-card text-[12px] text-muted-foreground hover:border-ring/60 hover:text-foreground"
            >
              {sessionLabel}
            </Button>
          )}
          {artifactCount !== undefined && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenArtifacts}
              className="h-8 justify-center truncate rounded-lg border-border bg-card text-[12px] text-muted-foreground hover:border-ring/60 hover:text-foreground"
            >
              Artifacts ({artifactCount})
            </Button>
          )}
          {!!askCount && (
            // Waiting on the user, so it reads a step brighter than its neighbours; a full row when it is the third.
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-slot="asks-button"
              onClick={onOpenAsks}
              className={cn("h-8 justify-center truncate rounded-lg border-ring/60 bg-card text-[12px] text-foreground hover:border-ring", sessionLabel && artifactCount !== undefined && "col-span-2")}
            >
              Asks ({askCount})
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
