import * as React from "react"
import { ClockIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useNow } from "@/components/ui/use-now"
import { cn } from "@/lib/utils"
import { clock, limitWords } from "./limit-words.mjs"

export type Limit = { provider: string; window: string | null; resetsAt: number | null; busy: boolean; waiting: boolean; at: number | null; off: string | null }
type Act = "at-reset" | "now" | "cancel"
const ACTS: Record<Act, [string, "outline" | "ghost"]> = { "at-reset": ["Resume at reset", "outline"], now: ["Resume now", "outline"], cancel: ["Don't resume", "ghost"] }

/** The row under the line that says a usage limit stopped the chat: when it goes on, and the buttons that change it. */
export function LimitLine({ limit, name, phone, drawn, act }: { limit: Limit; name: string; phone?: boolean; drawn: () => void; act: (action: Act) => Promise<unknown> }) {
  const now = useNow(), [busy, setBusy] = React.useState(false)
  const { before, time, after, acts } = limitWords(limit, name, now) as { before: string; time?: string; after?: string; acts: Act[] }
  React.useLayoutEffect(() => { drawn() }, []) // it loads after the messages, so the chat's own follow has run by then
  const press = (a: Act) => { setBusy(true); void act(a).finally(() => setBusy(false)) }
  return (
    <div data-slot="limit-line" data-waiting={limit.waiting || undefined} className="flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
      <p className="tabular-nums">
        <ClockIcon className="mr-1.5 inline size-3.5 align-[-2px]" aria-hidden="true" />
        {before}{time && <span data-slot="limit-time" className="text-link">{time}</span>}{after}
      </p>
      {acts.length > 0 && <div className={cn("flex gap-2", phone && "w-full flex-col")}>
        {acts.map((a) => <Button key={a} type="button" variant={ACTS[a][1]} size={phone ? "lg" : "xs"} className={phone ? "h-11 w-full" : undefined} disabled={busy} onClick={() => press(a)}>{ACTS[a][0]}</Button>)}
      </div>}
    </div>
  )
}

/** The clock on a waiting chat's row in the sidebar, before its title. */
export function LimitClock({ at, name }: { at: number | null; name: string }) {
  const say = at === null ? `Resumes when ${name} shows room again` : at <= Date.now() ? "Resumes as soon as it can" : `Resumes ${clock(at, Date.now())}`
  return (
    <span data-slot="thread-limit" role="img" aria-label={say} title={say} className="inline-flex">
      <ClockIcon />
    </span>
  )
}
