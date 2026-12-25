import * as React from "react"
import { ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { StepList, type Step } from "@/components/ui/tool-steps"

/**
 * The back lane's turns and what other chats sent (other) as one line across the chat, its label in a break at the middle
 * so it never reads as a group of steps. Opened, its entries, oldest first. The whole line is the button.
 * data-curs names each entry's message, in order, so a search pick finds the one to open.
 */
export function LaneLine({ events, dropped, phone, onToggle }: { events: (Step & { cur?: number })[]; dropped?: boolean; phone?: boolean; onToggle: () => void }) {
  // Opened, the newest 10 are listed and Show older lists them all. The list starts where it did when the line was opened,
  // so one that comes in joins it and pushes out none that is being read.
  const [open, setOpen] = React.useState(false), [from, setFrom] = React.useState(0)
  // Hide steps can shorten the list under it: never fewer than the newest 10.
  const start = Math.min(from, Math.max(0, events.length - 10))
  return (
    <Collapsible data-slot="lane-line" data-curs={events.map((e) => e.cur ?? "").join(" ")} open={open} onOpenChange={(next) => { setOpen(next); if (next) setFrom(Math.max(0, events.length - 10)); onToggle() }} className="flex flex-col gap-1.5">
      {/* The look of shadcn's marker, separator variant: a rule on each side, drawn by the button itself. */}
      <CollapsibleTrigger className={cn("group/lane flex w-full items-center gap-2 rounded-sm font-mono text-xs text-muted-foreground outline-none transition-colors before:mr-1 before:h-px before:min-w-4 before:flex-1 before:bg-border after:ml-1 after:h-px after:min-w-4 after:flex-1 after:bg-border hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50", phone && "min-h-11")}>
        <span className="flex items-center gap-1 whitespace-nowrap">
          {`Back lane · ${dropped ? "last " : ""}${events.length} ${events.length === 1 ? "event" : "events"}`}
          <ChevronRight className="size-3.5 transition-transform group-data-[panel-open]/lane:rotate-90" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {start > 0 && <Button type="button" data-slot="lane-older" variant="ghost" size="xs" className="mb-1 text-muted-foreground" onClick={() => setFrom(0)}>Show older</Button>}
        <StepList steps={events.slice(start)} />
      </CollapsibleContent>
    </Collapsible>
  )
}

type Place = { at?: Element; top: number; focus: HTMLElement | null; follows?: boolean }

/**
 * Holds the reader's place when the back lane's line moves or changes above what they read (a phone's browser may not
 * anchor the scroll itself), and keeps the keyboard on the line when the move takes it off. A class: only
 * getSnapshotBeforeUpdate sees the thread before React moves it. line: the line's message; next: the one after it.
 */
export class KeepPlace extends React.Component<{ line: unknown; next?: string; scroller: () => HTMLElement | null; follows: () => boolean; kept: (el: HTMLElement) => void }> {
  getSnapshotBeforeUpdate(was: Readonly<KeepPlace["props"]>): Place | null {
    if (was.line === this.props.line && was.next === this.props.next) return null
    const el = this.props.scroller(), rows = el?.querySelector('[data-slot="thread-messages"]') // display: contents, its rows are what is drawn
    if (!el || !rows) return null
    const line = rows.querySelector(':scope > [data-slot="lane-line"]')
    const focus = line?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
    if (this.props.follows()) return { top: 0, focus, follows: true }
    // The first thing in view that stays itself: a row of the thread, or one inside the open line. An open line that
    // shows more than what is above it in view is what is being read, so its own row is held, not the one above it.
    const view = el.getBoundingClientRect()
    const steps = [...(line?.querySelectorAll('[data-slot="step-list"] > div') ?? [])]
    const box = line?.getBoundingClientRect()
    const reading = !!box && steps.length > 0 && Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) > Math.max(0, box.top - view.top)
    const at = (reading ? steps : [...rows.children].flatMap((row) => (row === line ? steps : [row])))
      .find((row) => row.getBoundingClientRect().bottom > view.top)
    return { at, top: at?.getBoundingClientRect().top ?? 0, focus }
  }
  componentDidUpdate(_: unknown, __: unknown, place?: Place | null) {
    const el = this.props.scroller()
    if (!place || !el) return
    if (place.focus?.isConnected && document.activeElement !== place.focus) place.focus.focus({ preventScroll: true })
    // A follower: the line moving above the view makes the browser's scroll anchoring lower the view, which is not the
    // reader scrolling up. Recorded before the thread's follow looks.
    if (place.follows) return this.props.kept(el)
    if (!place.at?.isConnected) return
    const moved = place.at.getBoundingClientRect().top - place.top
    if (Math.abs(moved) < 1) return
    el.scrollTop += moved
    this.props.kept(el)
  }
  render() { return null }
}
