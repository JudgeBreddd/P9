// /next's bottom-right notices (the old screen's toast in cards-modal.mjs): its words, level and kind, on the pinned
// toast.tsx. A notice fades after 6 s (the old --toast-life); hovering the stack holds it. done: the old toast's second
// argument, kept for the Notification Center (a notice not done waits there).
import { toast } from "@/components/ui/toast"

export type Notice = { kind: string; txt: string; level?: string }
const TYPE: Record<string, string> = { ok: "success", warn: "warning", bad: "error" }

export function say(a: Notice, done = false) {
  toast.add({ title: a.txt, description: a.kind, type: a.level && TYPE[a.level], timeout: 6000, data: { ...a, done } })
}
