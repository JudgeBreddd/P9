import * as React from "react"
import { Input } from "@/components/ui/input"

// The open chat's private goal line, as the old card's (macro-card.mjs pcGoal): only the person sees it, it is never
// sent to the agent. Enter or leaving the box saves, Escape puts back the saved text. The draft stays in the box until
// the saved text comes back, so a refused save (said in the chat's note line) keeps what was typed, on its own chat:
// another chat and back finds it again, as the old card kept each chat's goal box.
const drafts = new Map<string, string>()
export function GoalLine({ chatId, goal, onSave, className }: { chatId: string; goal: string; onSave: (text: string) => void; className?: string }) {
  const [draft, setOwn] = React.useState<string | null>(() => drafts.get(chatId) ?? null)
  const setDraft = (d: string | null | ((d: string | null) => string | null)) => setOwn((was) => {
    const v = typeof d === "function" ? d(was) : d
    if (v === null) drafts.delete(chatId); else drafts.set(chatId, v)
    return v
  })
  const skip = React.useRef(false)
  React.useEffect(() => { setDraft((d) => (d !== null && d.trim() === goal ? null : d)) }, [goal])
  return (
    <label data-slot="goal-line" className={"flex flex-col gap-1 " + (className ?? "")}>
      <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Goal</span>
      <Input name="goal" maxLength={500} placeholder="What this chat is for" title="Only you see this; it is never sent to the agent"
        value={draft ?? goal}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
          if (e.key === "Escape") { e.stopPropagation(); skip.current = true; setDraft(null); e.currentTarget.blur() }
        }}
        onBlur={() => { if (skip.current) { skip.current = false; return } if (draft !== null && draft.trim() !== goal) onSave(draft) }}
      />
    </label>
  )
}
