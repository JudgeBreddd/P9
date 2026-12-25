import { ChevronRightIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"

// What a switch to another agent draws: the divider where it happened, the line above the box while the new agent is
// still owed its handover, and the question before a switch. Loaded when a chat first shows one of them.
// wrote: what the agent the chat left wrote for the new one (by, text), or why it wrote nothing (why).
export type Switched = { from: string; to: string; fromModel?: string; toModel?: string; by: string; mode?: string; handover?: string; wrote?: { by?: string; text?: string; why?: string } }
const PART = "next-scroll mt-1 max-h-72 overflow-auto rounded-lg border border-border bg-panel p-3 text-left text-xs whitespace-pre-wrap text-foreground/90"

// One mono line where the chat changed agents; the fold shows exactly what the new agent is given.
function SwitchDivider({ sw, time, timeFull }: { sw: Switched; time?: string; timeFull?: string }) {
  return (
    <div data-slot="switch-divider" className="flex flex-col items-center gap-1 text-xs text-muted-foreground/80">
      <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5">
        <span>Handover: {sw.from}{sw.fromModel && ` (${sw.fromModel})`} → {sw.to}{sw.toModel && ` (${sw.toModel})`}</span>
        <span title={timeFull}>{[time, `by ${sw.by}`].filter(Boolean).join(" · ")}</span>
      </div>
      {sw.mode && <div data-slot="switch-mode">{sw.mode}</div>}
      {sw.handover && (
        <Collapsible data-slot="switch-handover" className="w-full">
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="xs" className="group/ho mx-auto flex h-6 gap-1 text-xs text-muted-foreground" />}>
            <ChevronRightIcon className="size-3 group-data-[panel-open]/ho:rotate-90" />Handover
          </CollapsibleTrigger>
          <CollapsibleContent>
            {sw.wrote?.why && <div data-slot="switch-wrote" className="mt-1 text-left">{sw.wrote.why}</div>}
            {sw.wrote?.text && (
              <>
                <div className="mt-1 text-left">Written by {sw.wrote.by}</div>
                <pre data-slot="switch-wrote" className={PART}>{sw.wrote.text}</pre>
                <div className="mt-2 text-left">Recorded by P9</div>
              </>
            )}
            <pre className={PART}>{sw.handover}</pre>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

// The new agent starts with the next message, which carries the handover; the x switches back, while that still
// leaves nothing of the switch behind. That message first waits while the agent the chat left writes a handover of
// its own (to names both then): Skip sends it with P9's record alone.
function HandoverDue({ to, cancel }: { to: string | { writing: string; to: string }; cancel?: () => void }) {
  const writing = typeof to !== "string"
  return (
    <div data-slot="handover-due" role="status" className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
      {writing ? `${to.writing} is writing the handover for ${to.to}` : `Handover to ${to} when you send`}
      {cancel && (writing
        ? <Button type="button" variant="ghost" size="xs" title="Send now, with P9’s own record of the chat" className="h-5 px-1.5 text-xs" onClick={cancel}>Skip</Button>
        : <Button type="button" variant="ghost" size="icon-xs" aria-label="Cancel the switch" title="Cancel the switch" className="size-5" onClick={cancel}><XIcon /></Button>)}
    </div>
  )
}

// A switch asks first. Nothing is deleted, so Switch is the normal primary button. On a phone the question sits at the
// bottom of the screen, under the thumb.
function SwitchAsk({ ask, answer }: { ask: { title: string; text: string } | null; answer: (a: string) => void }) {
  return (
    <Dialog open={!!ask} onOpenChange={(open) => { if (!open) answer("no") }}>
      <DialogContent data-slot="switch-ask" showCloseButton={false} className="max-md:top-auto max-md:bottom-[max(0.5rem,env(safe-area-inset-bottom))] max-md:translate-y-0 sm:max-w-md">
        <DialogTitle>{ask?.title}</DialogTitle>
        <DialogDescription>{ask?.text}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => answer("no")}>Cancel</Button>
          <Button autoFocus onClick={() => answer("yes")}>Switch</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// One load serves the three: the props say which.
export default function SwitchPart(p: Parameters<typeof SwitchDivider>[0] | Parameters<typeof HandoverDue>[0] | Parameters<typeof SwitchAsk>[0]) {
  return "sw" in p ? <SwitchDivider {...p} /> : "to" in p ? <HandoverDue {...p} /> : <SwitchAsk {...p} />
}
