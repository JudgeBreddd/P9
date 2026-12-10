// Ctrl+K on /next: the command list (the old screen's #palette, controller.mjs). Its rows are the shared registry's
// (commands.mjs rows: [label, run, icon, hint]) then the chats to jump to; the caller builds them for what was typed.
// Lazy-loaded, so the page pays for it only on the first Ctrl+K.
import * as React from "react"
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"

export type Row = [string, () => void, unknown, string | undefined]

export default function CommandListDialog({ open, setOpen, rows }: { open: boolean; setOpen: (v: boolean) => void; rows: (q: string) => Row[] }) {
  const [q, setQ] = React.useState("")
  React.useEffect(() => { if (open) setQ("") }, [open])
  const list = rows(q.trim().toLowerCase())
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
