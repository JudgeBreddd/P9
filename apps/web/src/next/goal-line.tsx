import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { useEnterLeaves } from "./enter-leaves"
import { XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

// The open chat's private goal line, as the old card's: only the person sees it, it is never
// sent to the agent. Enter or leaving the box saves, Escape puts back the saved text. The draft stays in the box until
// the saved text comes back, so a refused save (said in the chat's note line) keeps what was typed, on its own chat:
// another chat and back finds it again, as the old card kept each chat's goal box.
const drafts = new Map<string, string>()
cantKeep.add(() => (drafts.size ? "a chat's goal, not saved yet" : null))
export function GoalLine({ chatId, goal, onSave, className }: { chatId: string; goal: string; onSave: (text: string) => Promise<boolean>; className?: string }) {
  const [draft, setOwn] = React.useState<string | null>(() => drafts.get(chatId) ?? null)
  const setDraft = (d: string | null | ((d: string | null) => string | null)) => setOwn((was) => {
    const v = typeof d === "function" ? d(was) : d
    if (v === null) drafts.delete(chatId); else drafts.set(chatId, v)
    return v
  })
  // Saved: the draft goes, also when another chat is shown by then, unless it was typed in again.
  const save = (text: string) => void onSave(text).then((ok) => { if (ok && drafts.get(chatId) === text) { drafts.delete(chatId); setOwn((d) => (d === text ? null : d)) } })
  const skip = React.useRef(false), box = React.useRef<HTMLInputElement>(null)
  useEnterLeaves(box)
  React.useEffect(() => { setDraft((d) => (d !== null && d.trim() === goal ? null : d)) }, [goal])
  return (
    <label data-slot="goal-line" className={"flex flex-col gap-1 " + (className ?? "")}>
      <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">Goal</span>
      <Input ref={box} name="goal" maxLength={500} placeholder="What this chat is for" title="Only you see this; it is never sent to the agent"
        value={draft ?? goal}
        onChange={(e) => setDraft(e.target.value === goal ? null : e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return // the keyboard's own key: it takes or drops the word (229: Safari)
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur() }
          if (e.key === "Escape") { e.stopPropagation(); skip.current = true; setDraft(null); e.currentTarget.blur() }
        }}
        onBlur={() => { if (skip.current) { skip.current = false; return } if (draft === null) return; if (draft.trim() === goal) setDraft(null); else save(draft) }}
      />
    </label>
  )
}

// The agent's own goal (Codex /goal), beside its bar, as the old screen's goal line: its state when
// not active, else "not met yet" with the agent's check count and its last check; Set again sends the stored goal to an
// agent started since (a restart drops it), Clear clears it here and in the agent. Both wait for the turn to end, and a
// chat that cannot take a message has neither.
export function AgentGoal({ chatId, goal, running, act, small, className }: { chatId: string; goal: { status: string; checks: number; lastCheck: string | null; fixed: boolean }; running: boolean; act: (id: string, action: "set" | "clear") => Promise<void>; small?: boolean; className?: string }) {
  const [busy, setBusy] = React.useState(false)
  const press = (a: "set" | "clear") => { setBusy(true); void act(chatId, a).finally(() => setBusy(false)) }
  const active = goal.status === "active"
  const st = !active ? goal.status : goal.checks ? `not met yet · ${goal.checks} ${goal.checks === 1 ? "check" : "checks"}` : ""
  const wait = running ? "Finish or stop the turn first" : undefined
  return (
    <div data-slot="agent-goal" className={"flex shrink-0 items-center gap-1 text-xs text-muted-foreground " + (className ?? "")}>
      {st && <span data-slot="goal-state" title={goal.lastCheck ? "Last check: " + goal.lastCheck : undefined}>{st}</span>}
      {!goal.fixed && active && <Button type="button" variant="outline" size={small ? "xs" : "sm"} className={small ? undefined : "h-9"} disabled={running || busy} title={wait ?? "A restart drops the agent's goal: send it to the agent again"} onClick={() => press("set")}>Set again</Button>}
      {!goal.fixed && <Button type="button" variant="ghost" size={small ? "icon-xs" : "icon"} className={small ? undefined : "size-9"} disabled={running || busy} title={wait ?? "Clear the goal, here and in the agent"} aria-label="Clear the goal" onClick={() => press("clear")}><XIcon /></Button>}
    </div>
  )
}
