// /next's bottom-right notices: its words, level and kind, on the pinned
// toast.tsx. A notice fades after 6 s (the old --toast-life); hovering the stack holds it. done: the old toast's second
// argument; a notice not done also waits in the Notification Center (kept) until dismissed there, as the old S.alerts.
// Every notice opens its one-notice window (shown, drawn by bell-windows.tsx) from its toast's Open or its row in the center.
// at: when it happened (the daemon's reading, else when said), shown in the center. key: what it is about; a newer notice
// with the same key replaces the kept one (a reading's return replaces its warning). restart: it asks for a restart of P9.
import { toast } from "@/components/ui/toast"
import { stays } from "./phone-chat.mjs"

// steps/after: commands to run by hand, then what next; start: where to start; setup/host: a remote's missing setup items.
export type SetupItem = { id: string; why?: string; command: string | null }
export type Notice = { kind: string; txt: string; level?: string; at?: number; key?: string; restart?: boolean; plain?: boolean
  steps?: string[]; after?: string; start?: string; setup?: SetupItem[]; host?: string
  // plain: a toast with no Open button, where it could be read as opening the file just stopped.
  // chat: the chat it is about; command: the one program of that chat it names, which Stop command ends.
  // join: a machine's request to join, by its id (machine-notices.ts).
  // machine: the linked machine it came from; none for this page's own P9.
  join?: string; machine?: string
  chat?: string; command?: { pid: number; start: string; text: string } }
const TYPE: Record<string, string> = { ok: "success", warn: "warning", bad: "error" }

let kept: Notice[] = []
// The failed scheduled jobs dismissed on this device, by the failure's time: the server names a job until it is fine again.
const JOB = /(^|:)health:job:/, DISMISSED = "p9-jobs-dismissed"
const dismissed = (): Record<string, number | undefined> => { try { return JSON.parse(localStorage.getItem(DISMISSED) || "{}") } catch { return {} } }
stays.add(() => kept.some((a) => a.level !== "ok" && !JOB.test(a.key ?? ""))) // said once, so a load would end it for good; a job's comes back while it still fails (again)
const up = new Map<string, string>() // the last toast of a key
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((fn) => fn())
export const notices = {
  get: () => kept,
  subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  dismiss: (a: Notice) => {
    if (JOB.test(a.key ?? "")) try { localStorage.setItem(DISMISSED, JSON.stringify({ ...dismissed(), [a.key!]: a.at })) } catch { /* no storage: back after a reload */ }
    kept = kept.filter((x) => x !== a); changed()
  },
  // Kept with no toast (a notice drawn again from a record after a reload), and taken away by its key.
  keep: (a: Notice) => { kept = [...kept.filter((x) => !a.key || x.key !== a.key), { ...a, at: a.at ?? Date.now() }]; changed() },
  // A failed job this device was told of before: back in the bell with no toast, unless dismissed or still there.
  again: (a: Notice) => { if (dismissed()[a.key!] !== a.at && !kept.some((x) => x.key === a.key && x.at === a.at)) notices.keep(a) },
  // A linked machine's notices, or with none this page's own P9's: all, or those gone() picks.
  clear: (machine: string | undefined, gone: (a: Notice) => boolean = () => true) => { kept = kept.filter((x) => x.machine !== machine || !gone(x)); changed() },
  forget: (key: string) => { const id = up.get(key); if (id) { up.delete(key); toast.close(id) } kept = kept.filter((x) => x.key !== key); changed() },
}
// back: opened from the Notification Center, which its Back and Dismiss return to (the old window's m.back).
export type Shown = { a: Notice; back: boolean } | null
let shown: Shown = null
export const alertWindow = {
  get: () => shown,
  show: (a: Notice, back = false) => { shown = { a, back }; changed() },
  close: () => { shown = null; changed() },
}

// open: what the toast's Open does in place of the one-notice window. Such a notice said again takes its own place, so two never show.
export function say(said: Notice, done = false, open?: () => void) {
  const a = { ...said, at: said.at ?? Date.now() }
  const id = toast.add({ id: open && a.key, title: a.txt, description: a.kind, type: a.level && TYPE[a.level], timeout: 6000, data: { ...a, done },
    actionProps: a.plain ? undefined : { children: "Open", onClick: open ?? (() => alertWindow.show(a)) } })
  if (a.key) up.set(a.key, id)
  if (!done) { kept = [...kept.filter((x) => !a.key || x.key !== a.key), a]; changed() }
}
