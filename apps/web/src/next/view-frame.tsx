import * as React from "react"

import { cn } from "@/lib/utils"
import { marksIn } from "./hold-place.mjs"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

// A view that opens as a window or as a tab of the side panel: the same parts draw both. Inside a tab they are plain
// elements that fill it, and what the reader did there (the inner tab, a half-written note) is kept while another tab is in front.
const Tab = React.createContext<Map<string, unknown> | null>(null)

/** Draws its views as a tab's content. keep: the tab's own store, held by the panel for as long as the tab is open. */
export const InTab = Tab.Provider
/** A box of a view (a comment, a question): in a tab it runs the full width and one thin line ends it. */
export const FLAT = "in-data-[slot=side-view]:rounded-none in-data-[slot=side-view]:border-0 in-data-[slot=side-view]:border-b in-data-[slot=side-view]:bg-transparent in-data-[slot=side-view]:px-0"
/** A view's own row of tabs: stays at the top of a view that scrolls as one (data-flow, see useFlow). On a phone it leaves room for the close button. */
export const TOP = "in-data-flow:sticky in-data-flow:top-0 in-data-flow:z-10 in-data-flow:-mx-4 in-data-flow:bg-background in-data-flow:px-4 max-sm:in-data-flow:bg-popover max-sm:in-data-flow:pt-2 max-sm:in-data-flow:pr-10"
/** A bar inside such a view that stays too: under the row of tabs, not over it. */
export const UNDER = "in-data-flow:top-7 in-data-flow:z-5 max-sm:in-data-flow:top-9"
/** The same for a strip about what is being read, with nothing behind it showing through. */
export const STAY = "in-data-flow:sticky in-data-flow:top-7 in-data-flow:z-5 in-data-flow:-mx-4 in-data-flow:bg-background in-data-flow:px-4 in-data-flow:py-1 max-sm:in-data-flow:top-9 max-sm:in-data-flow:bg-popover"
export const useInTab = () => React.useContext(Tab) !== null

const PHONE = "(width < 40rem)" // Tailwind's max-sm, where a window fills the screen
const watchPhone = (tell: () => void) => { const m = window.matchMedia(PHONE); m.addEventListener("change", tell); return () => m.removeEventListener("change", tell) }
/** The view scrolls as one, its header with the rest: in a tab, and in a window that fills a phone. */
export function useFlow() {
  const phone = React.useSyncExternalStore(watchPhone, () => window.matchMedia(PHONE).matches)
  return useInTab() || phone
}

/** What is being read stays in view when a window crosses that width (a phone is turned): another box scrolls from then on.
    panel: the content under the row of tabs. */
export function useSamePlace(flow: boolean, panel: React.RefObject<HTMLElement | null>) {
  const was = React.useRef(flow), kept = React.useRef<{ node: Element; under: number } | null>(null)
  const scroller = () => panel.current?.closest("[data-keep-scroll]")
  const edge = () => panel.current?.parentElement?.querySelector('[role="tablist"]')?.getBoundingClientRect().bottom ?? 0
  if (was.current !== flow) { // read while the page still has the old box
    was.current = flow
    const box = scroller(), top = edge(), rows = box ? marksIn(box, panel.current).map(({ node }) => ({ node, under: node.getBoundingClientRect().top - top })) : []
    kept.current = rows.find((r) => r.under >= 0) ?? rows[0] ?? null
  }
  React.useLayoutEffect(() => {
    const box = scroller(), at = kept.current
    kept.current = null
    // Twice: the row of tabs moves too, until it reaches the top.
    if (box && at) for (let i = 0; i < 2; i++) box.scrollTop += at.node.getBoundingClientRect().top - edge() - at.under
  }, [flow]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** React's useState, except that in a tab the value is still there when the tab comes back to the front. */
export function useKept<T>(name: string, initial: T | (() => T)) {
  const keep = React.useContext(Tab)
  const state = React.useState<T>(() => keep?.has(name) ? keep.get(name) as T : initial instanceof Function ? initial() : initial)
  React.useLayoutEffect(() => { keep?.set(name, state[0]) }, [keep, name, state[0]]) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

export function View({ open = true, close, children }: { open?: boolean; close: () => void; children: React.ReactNode }) {
  if (useInTab()) return <>{children}</>
  return <Dialog open={open} onOpenChange={(on) => { if (!on) close() }}>{children}</Dialog>
}

// The tab's sizes come last, so they win over the window's own.
export function ViewContent({ className, children, initialFocus, ...props }: React.ComponentProps<"div"> & Pick<React.ComponentProps<typeof DialogContent>, "initialFocus">) {
  if (!useInTab()) return <DialogContent className={className} initialFocus={initialFocus} {...props}>{children}</DialogContent>
  return <div className={cn("grid w-full grid-cols-1 gap-4 p-4 text-sm", className, "h-full max-h-none w-full max-w-none sm:h-full sm:max-w-none")} {...props}>{children}</div>
}

export function ViewTitle({ className, children, ...props }: React.ComponentProps<"h2">) {
  if (!useInTab()) return <DialogTitle className={className} {...props}>{children}</DialogTitle>
  return <h2 data-slot="dialog-title" className={cn("font-heading text-base leading-none font-medium", className, "pr-0")} {...props}>{children}</h2>
}

export function ViewDescription({ className, children, ...props }: React.ComponentProps<"div">) {
  if (!useInTab()) return <DialogDescription render={<div />} className={className} {...props}>{children}</DialogDescription>
  return <div className={cn("text-sm text-muted-foreground", className)} {...props}>{children}</div>
}
