// /next's bottom-right notices (the old screen's toast in cards-modal.mjs): its words, level and kind, on the pinned
// toast.tsx. A notice fades after 6 s (the old --toast-life); hovering the stack holds it. done: the old toast's second
// argument; a notice not done also waits in the Notification Center (kept) until dismissed there, as the old S.alerts.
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

export function say(a: Notice, done = false) {
  toast.add({ title: a.txt, description: a.kind, type: a.level && TYPE[a.level], timeout: 6000, data: { ...a, done } })
  if (!done) { kept = [...kept, a]; changed() }
}
