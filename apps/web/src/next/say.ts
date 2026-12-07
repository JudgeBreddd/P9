// /next's bottom-right notices (the old screen's toast in cards-modal.mjs): its words, level and kind, on the pinned
// toast.tsx. A notice fades after 6 s (the old --toast-life); hovering the stack holds it. done: the old toast's second
// argument; a notice not done also waits in the Notification Center (kept) until dismissed there, as the old S.alerts.
// Every notice opens its one-notice window (shown, drawn by bell.tsx) from its toast's Open or its row in the center.
import { toast } from "@/components/ui/toast"

export type Notice = { kind: string; txt: string; level?: string }
const TYPE: Record<string, string> = { ok: "success", warn: "warning", bad: "error" }

let kept: Notice[] = []
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((fn) => fn())
export const notices = {
  get: () => kept,
  subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
  dismiss: (a: Notice) => { kept = kept.filter((x) => x !== a); changed() },
}
// back: opened from the Notification Center, which its Back and Dismiss return to (the old window's m.back).
export type Shown = { a: Notice; back: boolean } | null
let shown: Shown = null
export const alertWindow = {
  get: () => shown,
  show: (a: Notice, back = false) => { shown = { a, back }; changed() },
  close: () => { shown = null; changed() },
}

export function say(a: Notice, done = false) {
  toast.add({ title: a.txt, description: a.kind, type: a.level && TYPE[a.level], timeout: 6000, data: { ...a, done },
    actionProps: { children: "Open", onClick: () => alertWindow.show(a) } })
  if (!done) { kept = [...kept, a]; changed() }
}
