// The machine chip in the box's row, drawn only with two or more machines: the open chat's machine, by its mono icon and
// name. On an empty chat it is a menu of every machine, and a pick starts the chat again on that machine (the store's
// pickMachine); a machine that cannot take a chat is listed with why and cannot be picked. On a started chat it only says
// where the chat runs. Lazy-loaded, so a single-machine startup carries none of it.
import { ChevronDown } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MachineIcon } from "./machine-icon"
import type { MachineEntry } from "./machines.mjs"

// Why a machine cannot take a new chat; "" when it can. One that does not answer, whether the list has noticed
// yet (its "Cannot reach machine") or still says connected (down), is Connecting… until it is lost, then Offline; the other reasons are Settings > Your machines' words.
export const machineWhyNot = (m: MachineEntry & { down?: boolean }) =>
  m.status === "outdated" ? m.error || "too old: update first, then connect"
    : m.status === "connecting" ? "Connecting…"
    : m.status !== "connected" ? (m.error && m.error !== "Cannot reach machine" ? m.error : m.lost ? "Offline" : "Connecting…")
    : m.down ? (m.lost ? "Offline" : "Connecting…")
    : m.hold ? "On hold" : ""

// A linked machine with no name of its own is known by its address: the host alone, without the tailnet's suffix.
const short = (m: MachineEntry) => m.name || m.address.replace(/^https?:\/\//, "").replace(/\.[^.]+\.ts\.net(:\d+)?$/, "") || m.id

// Starts narrow and grows into the room the model pick leaves: in a tight row the name is cut first, down to a few letters.
const LOOK = "flex h-7 max-w-max min-w-0 grow basis-20 items-center gap-1 rounded-sm px-1.5 text-xs text-muted-foreground"

export function MachineChip({ machines, at, pick, onPick }: {
  machines: MachineEntry[]
  at: string // the open chat's machine
  pick: boolean // an empty chat: the chip is a menu
  onPick: (id: string) => void
}) {
  const here = machines.find((m) => m.id === at)
  if (!here) return null
  const face = <><MachineIcon icon={here.icon} kind={here.kind} className="size-3.5" /><span className="max-w-28 truncate">{short(here)}</span></>
  if (!pick) return <span data-slot="machine-chip" data-machine={at} title={`This chat runs on ${short(here)}`} className={LOOK}>{face}</span>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger data-slot="machine-chip" data-machine={at} aria-label={`Machine: ${short(here)}`} title="The machine this chat starts on"
        className={LOOK + " glass-held transition-colors outline-none hover:text-foreground focus-visible:text-foreground aria-expanded:text-foreground"}>
        {face}<ChevronDown className="size-3 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      {/* Solid, not glass: it opens over the box, and a draft typed there would show through the reasons. */}
      <DropdownMenuContent side="top" align="start" className="w-64 bg-popover">
        <DropdownMenuRadioGroup value={at} onValueChange={(id) => onPick(id as string)}>
          <DropdownMenuLabel>Start this chat on</DropdownMenuLabel>
          {machines.map((m) => {
            const why = machineWhyNot(m)
            return (
              <DropdownMenuRadioItem key={m.id} value={m.id} closeOnClick disabled={!!why} data-machine={m.id} className={why ? "items-start py-1.5" : undefined}>
                <MachineIcon icon={m.icon} kind={m.kind} className={"size-3.5" + (why ? " mt-0.5" : "")} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate">{short(m)}</span>
                  {why && <span data-slot="machine-why" className="text-xs leading-snug whitespace-normal text-muted-foreground">{why}</span>}
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
