import { useEffect, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Panel } from "@/components/ui/panel"

import { askDrafts } from "./cant-keep"
import { ago } from "./live-store.mjs"

// An Ask (asks.mjs): a question an agent put to the user while it kept working, as the daemon shows it. sending: an answer
// from this window is on its way; error: why the last one did not go.
export type UserAsk = {
  id: string
  chat: string
  question: string
  recommended?: string
  options?: string[]
  // pick some: the user ticks all or some of options (ticked start ticked); Send answers the ticked ones, one a line, in the order ticked.
  pick?: "some"
  ticked?: string[]
  why?: string
  // The pull request this Ask asks to merge, as its GitHub link: P9 closes the Ask once it is merged.
  merges?: string
  at: string
  state: "open" | "delivering" | "answered" | "withdrawn"
  // merged: P9 saw the pull request it asked to merge merged.
  withdrawnBy?: "agent" | "user" | "p9" | "merged"
  answer?: string
  // The asking agent's short name; what it went with while the Ask waited (the Ask stays open); else what it goes with, and when.
  agent?: string
  chose?: { choice: string; why?: string; by: "timer" | "agent"; at: string }
  ifNoAnswer?: { choice: string; at: string }
  sending?: boolean
  error?: string
  // The worker chat whose Ask this is, in a front chat's Asks list.
  from?: string
  // The machine it is on, in the list with machines linked.
  machineId?: string
  // P9's own question about the chat (asks.mjs raise), not the agent's.
  p9?: boolean
}

// The daemon takes an answer of up to this many characters (asks.mjs ANSWER_MAX).
const ANSWER_MAX = 10000
const NONE = "None of these"

const prOf = (ask: UserAsk) => `PR #${ask.merges?.split("/").pop()}`

// One line once it is settled: the answer given (or being delivered), or that it was withdrawn; the question on hover.
function AskLine({ ask }: { ask: UserAsk }) {
  const text =
    ask.state === "withdrawn" ? `${ask.withdrawnBy === "merged" ? `${prOf(ask)} merged` : ask.withdrawnBy === "user" ? "Dismissed" : "Withdrawn"}: ${ask.question}`
    : ask.state === "delivering" ? (ask.answer ? `Sending your answer: ${ask.answer}` : "An answer is being sent")
    : ask.chose && ask.answer === ask.chose.choice ? `You kept: ${ask.answer}`
    : ask.answer ? `You answered: ${ask.answer}` : "Answered"
  return (
    <div data-ask-state={ask.state} title={`${ask.question}\n\n${ask.answer ?? ""}`.trim()} className="min-w-0 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground">
      <p className="truncate">{text}</p>
      {ask.error && <p role="alert" className="mt-1 whitespace-normal text-destructive">{ask.error}</p>}
    </div>
  )
}

// It outlives the block, which goes when the drawer closes or another chat opens. NextApp names it before an update.
const unsent = askDrafts
const keep = (id: string, more: { text?: string; picked?: string[] }) => unsent.set(id, { ...unsent.get(id), ...more })

// The Ask's block, under the message that asked it (place 'chat') or in the Asks list ('list', with jump to its message).
// Open: the question, why, the recommended answer as the main button, the other options, None of these (always), and a box
// for an answer in the user's own words; its age while it waits. Once its agent went on with a choice: that choice and why,
// with Keep it as the main button instead (sent as the choice itself, which asks.mjs reads as kept).
// pick some: the options are tick boxes and one Send. Answered, being delivered or withdrawn: one line.
// early: it is on the phone's saved screen, so it can be filled in but not sent until the fresh list is in.
// prose: draws the Ask's texts (not its answer buttons) with a message's links (NextApp.tsx's askProse).
// onAnswer(null): dismissed, which is no answer. Not on P9's own question: dismissing that means its no, and it has a button for no.
export function AskBlock({ ask, early, onAnswer, onJump, prose = (s) => s }: { ask: UserAsk; early?: boolean; onAnswer: (text: string | null) => void; onJump?: () => void; prose?: (text: string) => ReactNode }) {
  const [text, setText] = useState(unsent.get(ask.id)?.text ?? "")
  const [picked, setPicked] = useState<string[]>(unsent.get(ask.id)?.picked ?? ask.ticked ?? [])
  const [, tick] = useState(0)
  const open = ask.state === "open"
  useEffect(() => {
    if (!open) return
    const t = setInterval(() => tick((n) => n + 1), 30000)
    return () => clearInterval(t)
  }, [open])
  if (!open) return <AskLine ask={ask} />
  const age = ago(Date.parse(ask.at))
  const busy = !!ask.sending || !!early, some = ask.pick === "some", chose = ask.chose
  // What the main button does not already say. After a choice, the recommended answer is one of the others.
  const others = [...new Set([...(chose && ask.recommended ? [ask.recommended] : []), ...(ask.options ?? [])])].filter((o) => o !== (chose ? chose.choice : ask.recommended) && o !== NONE)
  const agent = ask.agent ?? "The agent", left = ask.ifNoAnswer ? Math.max(1, Math.ceil((Date.parse(ask.ifNoAnswer.at) - Date.now()) / 60000)) : 0
  // A long option wraps inside the block instead of widening it; on a touch screen each is a finger's height.
  const choice = "h-auto min-h-8 max-w-full whitespace-normal py-1 text-left pointer-coarse:min-h-11"
  return (
    <Panel
      title="Ask"
      data-ask-open=""
      // In the list the jump takes the title's place: both do not fit beside the age and Dismiss.
      className={"min-w-0 pointer-coarse:[&>header]:h-11" + (onJump ? " [&_h2]:sr-only" : "")}
      actions={
        <span className="flex flex-1 items-center justify-end gap-1 text-xs whitespace-nowrap text-muted-foreground">
          {onJump && (
            <Button type="button" variant="link" size="xs" className="mr-auto px-0" onClick={onJump}>
              Show in chat
            </Button>
          )}
          <span title={new Date(ask.at).toLocaleString()}>{age === "now" ? "asked just now" : `asked ${age} ago`}</span>
          {!ask.p9 && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} title="Closes this Ask without an answer. The agent is told it is not a yes or a no." className="px-1.5 text-xs pointer-coarse:h-11" onClick={() => onAnswer(null)}>
              Dismiss
            </Button>
          )}
        </span>
      }
    >
      <div className="flex min-w-0 flex-col gap-2 px-2.5 pb-2.5">
        <p className="text-sm whitespace-pre-wrap break-words">{prose(ask.question)}</p>
        {ask.why && <p className="text-xs whitespace-pre-wrap break-words text-muted-foreground">{prose(ask.why)}</p>}
        {ask.merges && <p data-ask-merges="" title={ask.merges} className="text-xs text-muted-foreground">Closes by itself once {prOf(ask)} is merged.</p>}
        {chose && (
          <div data-ask-chose="" className="flex min-w-0 flex-col items-start gap-1.5 rounded-md bg-muted px-2.5 py-2">
            <p className="max-w-full text-sm font-medium whitespace-pre-wrap break-words">
              {agent} went with {prose(chose.choice.replaceAll("\n", ", "))}
            </p>
            {(chose.why || chose.by === "timer") && <p className="max-w-full text-xs whitespace-pre-wrap break-words text-muted-foreground">{prose(chose.why ?? "No answer came in time.")}</p>}
            <Button type="button" disabled={busy} className={choice} onClick={() => onAnswer(chose.choice)}>
              Keep it
            </Button>
          </div>
        )}
        {!chose && ask.ifNoAnswer && (
          <p data-ask-if-none="" className="text-xs break-words text-muted-foreground">
            With no answer, {agent} goes with {prose(ask.ifNoAnswer.choice.replaceAll("\n", ", "))} {left < 60 ? `in ${left} min` : `at ${new Date(ask.ifNoAnswer.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`}.
          </p>
        )}
        {some && (
          <div className="flex flex-col gap-1.5">
            {ask.options!.map((o) => (
              <label key={o} className="flex items-start gap-2 text-sm pointer-coarse:min-h-11">
                <Checkbox checked={picked.includes(o)} className="mt-0.5" onCheckedChange={(v) => {
                  const next = v ? [...picked, o] : picked.filter((x) => x !== o)
                  keep(ask.id, { picked: next })
                  setPicked(next)
                }} />
                <span className="min-w-0 break-words">{prose(o)}</span>
              </label>
            ))}
            <Button type="button" variant={chose ? "outline" : "default"} disabled={busy || !picked.length} className={choice + " self-start"} onClick={() => onAnswer(picked.join("\n"))}>
              Send {picked.length} ticked
            </Button>
          </div>
        )}
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {!some && !chose && ask.recommended && (
            <Button type="button" disabled={busy} className={choice} title="Recommended" onClick={() => onAnswer(ask.recommended!)}>
              {ask.recommended}
            </Button>
          )}
          {!some && others.map((o) => (
            <Button key={o} type="button" variant="outline" disabled={busy} className={choice} onClick={() => onAnswer(o)}>
              {o}
            </Button>
          ))}
          <Button type="button" variant="ghost" disabled={busy} className={choice} onClick={() => onAnswer(NONE)}>
            {NONE}
          </Button>
        </div>
        <form
          className="flex min-w-0 gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim() && !busy) onAnswer([...picked, text.trim()].join("\n")) // the ticks stay (picked is empty unless pick some)
          }}
        >
          <Input value={text} maxLength={ANSWER_MAX} disabled={ask.sending} aria-label="Your answer" placeholder="Your own answer" onChange={(e) => { keep(ask.id, { text: e.target.value }); setText(e.target.value) }} className="pointer-coarse:h-11" />
          <Button type="submit" variant="outline" disabled={busy || !text.trim()} className="pointer-coarse:h-11">
            {ask.sending ? "Sending…" : "Send"}
          </Button>
        </form>
        {ask.error && <p role="alert" className="text-xs text-destructive">{ask.error}</p>}
      </div>
    </Panel>
  )
}
