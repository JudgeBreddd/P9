// Ctrl+K on /next: the command list. Its rows are the shared registry's
// (commands.mjs rows: [label, run, icon, hint]), this chat's macros, the projects and the chats to jump to, for what was typed.
// Lazy-loaded, so the page pays for it only on the first Ctrl+K.
import * as React from "react"
import { Command, CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command"
import { MAINTENANCE } from "../maintenance.mjs"

type Row = [string, () => void, unknown, string | undefined]
const MAINTAIN_IDS = new Set(["mtReload", "mtRestart", "mtRepair", "mtRebuild"])

type Agent = { id: string; name: string }
type Chat = { id: string; title: string; projectName: string; updated: string; archived?: boolean }
// project: the one a new chat goes to. all: the listed chats and the earlier ones nobody opened yet, which come up only by name.
type From = { cmds: { rows: (q: string) => unknown[] }; snap: any; store: any; project: string | null; chats: Chat[]; all: Chat[]; newChat: (agent: string) => void; openProject: (id: string) => void; openChat: (id: string) => void }

function rows(q: string, extra: Row[], { cmds, snap, store, project, chats, all, newChat, openProject, openChat }: From): Row[] {
  // With nothing typed, the 5 newest open chats; else up to 20 whose title matches.
  const named = (label: string) => label.toLowerCase().includes(q), open = (q ? all : chats).filter((c) => !c.archived && named(c.title)).slice(0, q ? 20 : 5)
  // This chat's macros, as its card's Run button runs them.
  const macros = (snap.macros as { id: string; title: string; running?: boolean }[]).filter((m) => named(m.title))
    .map((m): Row => [m.title, () => store.toggleMacro(m.id, "run"), undefined, m.running ? "Macro · running" : "Macro"])
  // A New chat row for each agent the machine it would start on has.
  const starts = ((store.newChatAgents?.(project) ?? store.startable?.() ?? []) as Agent[])
    .map((a): Row => [`New ${a.name} chat`, () => newChat(a.id), undefined, undefined]).filter(([label]) => named(label))
  // With something typed, the projects whose name matches, to their page.
  const projects = q ? (snap.projects as { id: string; name: string; archived?: boolean }[]).filter((p) => !p.archived && named(p.name))
    .map((p): Row => [p.name, () => openProject(p.id), undefined, "Project"]) : []
  return [...cmds.rows(q) as Row[], ...extra, ...starts, ...macros, ...projects, ...open.map((c): Row => [c.title, () => openChat(c.id), undefined, [c.projectName, c.updated].filter(Boolean).join(" · ")])]
}

export default function CommandListDialog({ open, setOpen, from }: { open: boolean; setOpen: (v: boolean) => void; from: From }) {
  const [q, setQ] = React.useState("")
  React.useEffect(() => { if (open) setQ("") }, [open])
  const needle = q.trim().toLowerCase()
  // Settings > Maintenance rows load with the palette instead of at startup.
  const extra: Row[] = MAINTENANCE
    .filter((m) => MAINTAIN_IDS.has(m.id) && m.when() && (!needle || m.label.toLowerCase().includes(needle)))
    .map((m) => [m.label, () => void import("./settings").then((s) => s.MAINTAIN[m.id]?.()), undefined, undefined])
  const list = rows(needle, extra, from)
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
