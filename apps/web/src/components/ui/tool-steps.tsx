import * as React from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { CodeView } from "@/components/ui/code-view"
import { DiffStats, DiffView, patchStats } from "@/components/ui/diff-view"

/**
 * One call an agent made, said as what it did — "Read search.py", "Searched for …" —
 * rather than as a tool's name and its arguments.
 */
export type Step = {
  id: string
  /** What the call did, in one line. */
  label: string
  status: "running" | "done" | "error"
  /** What it was asked to do in full: a command, a query, a path. */
  detail?: string
  /** What `detail` is called when the row is opened. */
  detailLabel?: string
  /** Drawn when the row is opened, for a row that is not a call. */
  body?: React.ReactNode
  output?: string
  error?: string
  /** A unified patch: the row then reads as a diff. */
  patch?: string
  /** The patch is only the first part of the change: its counts are marked as partial. */
  partial?: boolean
}

const lineClass =
  "flex w-fit max-w-full items-center gap-2 text-[13px] text-muted-foreground transition-colors hover:text-foreground disabled:hover:text-muted-foreground"

/**
 * A command or its output as a Code Block. A text sent wrapped in its own Markdown fence (```console … ```) shows what
 * is inside it, in the fence's language; output with terminal colour codes shows them as colours.
 */
function OutputBlock({
  label,
  text,
  tone,
  language,
  className,
}: {
  label: string
  text: string
  tone?: "error"
  language?: string
  className?: string
}) {
  const fenced = /^\s*(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)\n?\1\s*$/.exec(text)
  const code = fenced ? fenced[3] : text
  // Colour codes are drawn as colours whatever the fence calls its language (a "console" fence of coloured output).
  const lang = /\x1b\[[\d;]*m/.test(code) ? "ansi" : fenced?.[2].trim() || language
  return (
    <div data-slot="output-block" className={className}>
      <CodeView title={label} code={code} language={lang} size="sm" tone={tone} wrap />
    </div>
  )
}

/** One call on one line; opened, its diff when it changed a file, then the call itself and its output. */
function StepRow({ step, labels }: { step: Step; labels?: Partial<StepLabels> }) {
  const [open, setOpen] = React.useState(false)
  const words = { ...defaultLabels, ...labels }
  const canOpen = Boolean(step.patch || step.detail || step.output || step.error || step.body)

  return (
    <Collapsible open={open} onOpenChange={setOpen} disabled={!canOpen} data-slot="step-row" className="flex flex-col gap-1.5">
      <CollapsibleTrigger
        aria-expanded={canOpen ? open : undefined}
        className={cn(lineClass, step.status === "running" && "animate-pulse")}
      >
        <span className="truncate text-[12.5px]">{step.label}</span>
        {step.patch && <DiffStats {...patchStats(step.patch)} partial={step.partial} />}
        {canOpen && <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />}
      </CollapsibleTrigger>

      <CollapsibleContent className="flex flex-col gap-1.5">
        {step.body}
        {step.patch && <DiffView patch={step.patch} />}
        {step.detail && <OutputBlock label={step.detailLabel ?? words.detail} text={step.detail} />}
        {step.error ? (
          <OutputBlock label={words.error} text={step.error} tone="error" />
        ) : (
          step.output && <OutputBlock label={words.output} text={step.output} />
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

type StepLabels = { detail: string; output: string; error: string }
const defaultLabels: StepLabels = { detail: "Input", output: "Output", error: "Error" }

/** Calls as a list of what each one did; a row opens to the call itself. */
function StepList({ steps, labels, className }: { steps: Step[]; labels?: Partial<StepLabels>; className?: string }) {
  return (
    <div data-slot="step-list" className={cn("glass-panel flex flex-col divide-y divide-border rounded-md", className)}>
      {steps.map((step) => (
        <div key={step.id} className="px-2.5 py-1.5">
          <StepRow step={step} labels={labels} />
        </div>
      ))}
    </div>
  )
}

/** Everything a run of calls changed in files, so a folded group still shows it. */
function totalStats(steps: Step[]) {
  const patches = steps.flatMap((step) => (step.patch ? [patchStats(step.patch)] : []))
  if (patches.length === 0) return null
  const sum = patches.reduce((sum, stats) => ({ added: sum.added + stats.added, removed: sum.removed + stats.removed }))
  return { ...sum, partial: steps.some((step) => step.patch && step.partial) }
}

/**
 * A run of tool calls with nothing said between them. Several in a row say
 * little more than one does, so they fold into one line that can be opened:
 * a long run of calls does not keep pushing the bottom of the page down.
 * What the agent is doing this moment belongs on the turn's status line,
 * not here.
 */
function StepGroup({
  steps,
  summary,
  labels,
  defaultOpen = false,
}: {
  steps: Step[]
  /** The folded line. Defaults to a count of the calls. */
  summary?: string
  labels?: Partial<StepLabels>
  defaultOpen?: boolean
}) {
  const running = steps.some((step) => step.status === "running")
  const [open, setOpen] = React.useState(defaultOpen)
  const stats = totalStats(steps)

  if (steps.length === 1 && !running) return <StepRow step={steps[0]} labels={labels} />

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-slot="step-group" className="flex flex-col gap-1.5">
      <CollapsibleTrigger className={lineClass}>
        <span className="truncate text-[12.5px]">
          {summary ?? `${running ? "Running" : "Ran"} ${steps.length} ${steps.length === 1 ? "step" : "steps"}`}
        </span>
        {stats && <DiffStats {...stats} />}
        <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <StepList steps={steps} labels={labels} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export { StepGroup, StepList, StepRow, OutputBlock }
