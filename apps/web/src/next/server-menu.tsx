// The Workspace card's machine line on the desktop: a click opens the old screen's server menu (controller.mjs
// renderServerMenu): the machines to work on, This computer, Disconnect, and Add a machine (Settings > Remote Connect).
// Connect and This computer: main reloads the window onto the chosen P9, so nothing here draws again.
import { ChevronDownIcon } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { machineLine, machineName, type Machine } from "./machine"

type Bridge = { server: (host?: string | null) => Promise<unknown>; serverOff?: () => Promise<unknown> }

export default function ServerMenu({ line, machine, reread, addMachine }: { line: string; machine: Machine | null; reread: () => void; addMachine: () => void }) {
  const p9 = (window as unknown as { p9: Bridge }).p9
  const { host = null, last = null, remotes = [], hosts = [] } = machine ?? {}
  // The remote in use and the last one used first, as the old menu.
  const all = [...new Set([host, last, ...remotes, ...hosts])].filter((h): h is string => !!h)
  const go = (h: string | null) => { if (h !== host) void p9.server(h).catch(() => {}) }
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) reread() }}>
      <DropdownMenuTrigger
        data-slot="workspace-server"
        title={"This window works on " + (host ? line : "this computer") + ". Click to pick another machine."}
        className="flex min-w-0 items-center gap-1 rounded-md text-left font-medium text-foreground outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{line}</span>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      {/* Solid, not the shared see-through glass: it opens over the card's own buttons. Lined up with the line's end so it
          stays inside the card at the window's right edge. */}
      <DropdownMenuContent align="end" sideOffset={4} className="w-64 bg-popover before:hidden">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Work on</DropdownMenuLabel>
          <DropdownMenuItem aria-current={!host || undefined} onClick={() => go(null)} className="text-xs">
            <span className="truncate">{machineLine({ ...machine, host: null })}</span>
            {!host && <span className="ml-auto text-xs text-muted-foreground">In use</span>}
          </DropdownMenuItem>
          {all.map((h) => (
            <DropdownMenuItem key={h} aria-current={h === host || undefined} onClick={() => go(h)} className="text-xs">
              <span className="truncate">{machineName(machine, h)}</span>
              {h === host && <span className="ml-auto text-xs text-muted-foreground">In use</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {host && (
          <DropdownMenuItem
            title={"Back to this computer, and P9 on " + line + " turns off. Pick another machine above to leave it running."}
            onClick={() => void (p9.serverOff ? p9.serverOff() : p9.server(null)).catch(() => {})}
            className="text-xs"
          >
            Disconnect and turn off P9 on {line}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={addMachine} className="text-xs">Add a machine…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
