import * as React from "react"

import { cn } from "@/lib/utils"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

// A view that opens as a window or as a tab of the side panel: the same parts draw both. Inside a tab they are plain
// elements that fill it, and what the reader did there (the inner tab, a half-written note) is kept while another tab is in front.
const Tab = React.createContext<Map<string, unknown> | null>(null)

/** Draws its views as a tab's content. keep: the tab's own store, held by the panel for as long as the tab is open. */
export const InTab = Tab.Provider
export const useInTab = () => React.useContext(Tab) !== null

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
