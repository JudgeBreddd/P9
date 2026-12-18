// The Workspace card's machine line on the desktop: a click opens the old screen's server menu (controller.mjs
// renderServerMenu): the machines to work on, This computer, Disconnect, and Add a machine (Settings > Remote Connect).
// Connect and This computer: main reloads the window onto the chosen P9, so nothing here draws again.
import * as React from "react"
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

type Bridge = {
  server: (host?: string | null) => Promise<unknown>; serverOff?: () => Promise<unknown>
  remoteState?: (host: string) => Promise<string>; getStatus?: () => Promise<{ status?: string; error?: string }>
  remoteAgents?: (names: null) => Promise<unknown>
}
// Each machine's row says how it stands, as the old menu (controller.mjs PROBE_STATE, SERVER_STATE): a saved or last-used
// remote is asked whether P9 runs there; the remote in use, whether this window still reaches its P9.
type Said = [dot: "off" | "ok" | "warn" | "bad" | "wait", say: string]
const PROBE: Record<string, Said> = { p9: ["ok", "P9 running"], "no-p9": ["warn", "P9 not running"], unreachable: ["bad", "Unreachable"] }
const IN_USE: Record<string, Said> = { ok: ["ok", "Connected"], "server-no-p9": ["warn", "P9 not running"], "server-connecting": ["wait", "Connecting…"], "server-dropped": ["wait", "Connecting…"] }
const OFF: Said = ["off", ""]
// Own keys only: a host or a state may be named "constructor".
const own = (o: Record<string, Said>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined)
const DOT = { off: "bg-muted-foreground/30", ok: "bg-success", warn: "bg-status-interrupted", bad: "bg-destructive", wait: "bg-muted-foreground/50 animate-pulse" }

export default function ServerMenu({ line, machine, reread, addMachine, slim, askNow }: {
  line: string; machine: Machine | null; reread: () => void; addMachine: () => void
  slim?: boolean // the remote in use runs a Temporary P9, which downloads only the agents picked for it
  askNow?: () => void // read main's status now, so the agents question opens at once
}) {
  const p9 = (window as unknown as { p9: Bridge }).p9
  const { host = null, last = null, remotes = [], hosts = [] } = machine ?? {}
  // The remote in use and the last one used first, as the old menu.
  const all = [...new Set([host, last, ...remotes, ...hosts])].filter((h): h is string => !!h)
  const go = (h: string | null) => { if (h !== host) void p9.server(h).catch(() => {}) }
  const [said, setSaid] = React.useState<Record<string, Said>>({})
  // Each check fills in only the menu it started in: a close and reopen starts again, and an older answer is dropped.
  const round = React.useRef(0)
  const check = () => {
    const n = ++round.current, put = (h: string) => (x: Said) => { if (round.current === n) setSaid((o) => ({ ...o, [h]: x })) }
    const probed = all.filter((h) => h === host || remotes.includes(h) || h === last)
    setSaid(Object.fromEntries(probed.map((h) => [h, ["wait", "Checking…"] as Said])))
    for (const h of probed) {
      if (h === host) p9.getStatus?.().then((s) => put(h)(own(IN_USE, s.status === "ok" ? "ok" : s.error ?? "") ?? PROBE.unreachable), () => {})
      else p9.remoteState?.(h).then((st) => put(h)(own(PROBE, st) ?? PROBE.unreachable), () => {})
    }
  }
  // A row: its dot, its name, how it stands. A machine not asked about (only saved or last-used ones are) has a grey dot.
  const row = (h: string | null, name: string) => {
    const [dot, say] = h === null ? (host ? OFF : ["ok", "In use"] as Said) : own(said, h) ?? OFF
    return <>
      <span data-slot="server-dot" data-s={dot} aria-hidden="true" className={"size-2 shrink-0 rounded-full " + DOT[dot]} />
      <span className="truncate">{name}</span>
      {say && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{say}</span>}
    </>
  }
  return (
    <DropdownMenu onOpenChange={(open) => { if (open) { reread(); check() } else round.current++ }}>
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
          <DropdownMenuItem data-slot="server-row" aria-current={!host || undefined} onClick={() => go(null)} className="text-xs">
            {row(null, machineLine({ ...machine, host: null }))}
          </DropdownMenuItem>
          {all.map((h) => (
            <DropdownMenuItem key={h} data-slot="server-row" aria-current={h === host || undefined} onClick={() => go(h)} className="text-xs">
              {row(h, machineName(machine, h))}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {/* The after-connect question again, with only which agents to download there (remote-connect.tsx). */}
        {host && slim && p9.remoteAgents && (
          <DropdownMenuItem onClick={() => void p9.remoteAgents!(null).catch(() => {}).finally(() => askNow?.())} className="text-xs">
            AI agents on {line}…
          </DropdownMenuItem>
        )}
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
