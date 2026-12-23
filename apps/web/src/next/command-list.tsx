// Ctrl+K on /next: the command list. Its rows are the shared registry's
// (commands.mjs rows: [label, run, icon, hint]) then the chats to jump to; the caller builds them for what was typed.
// Lazy-loaded, so the page pays for it only on the first Ctrl+K.
import * as React from "react"
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { MAINTENANCE } from "../maintenance.mjs"

export type Row = [string, () => void, unknown, string | undefined]
const MAINTAIN_IDS = new Set(["mtReload", "mtRestart", "mtRepair", "mtRebuild"])

export default function CommandListDialog({ open, setOpen, rows }: { open: boolean; setOpen: (v: boolean) => void; rows: (q: string, extra?: Row[]) => Row[] }) {
  const [q, setQ] = React.useState("")
  React.useEffect(() => { if (open) setQ("") }, [open])
  const needle = q.trim().toLowerCase()
  // Settings > Maintenance rows load with the palette instead of at startup.
  const extra: Row[] = MAINTENANCE
    .filter((m) => MAINTAIN_IDS.has(m.id) && m.when() && (!needle || m.label.toLowerCase().includes(needle)))
    .map((m) => [m.label, () => void import("./settings").then((s) => s.MAINTAIN[m.id]?.()), undefined, undefined])
  const list = rows(needle, extra)
  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command list" description="Run a command or open a chat">
      <Command shouldFilter={false}>
        <CommandInput value={q} onValueChange={setQ} placeholder="Type a command or a chat's name" aria-label="Search commands and chats" />
        <CommandList data-slot="next-commands">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          {list.map(([label, run, , hint], i) => (
            <CommandItem key={i + label} value={i + label} onSelect={() => { setOpen(false); run() }}>
              <span className="truncate">{label}</span>
              {hint && <CommandShortcut className="tracking-normal">{hint}</CommandShortcut>}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
