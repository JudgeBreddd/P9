import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

import { answerContent } from "../chat-events.mjs"

// A question the agent asked as a form (chat-events.mjs keeps its fields): one choice, several, or text, drawn inside
// its AskCard. Values are named as the old screen's form names them (f<i>; a multi's boxes f<i>~<j>, there when ticked),
// so one function (chat-events.mjs answerContent) shapes the reply for both. touched: the fields the user changed (an
// untouched optional field is left out). onAnswer(null) declines. A form P9 cannot show faithfully (unsupported) can
// only be declined or answered in a message. draft: the card's ID with its question and field keys (an agent restarted
// may number a new question's request as an old one's); what was picked and typed is kept under it, so a chat switch and
// back finds it as left, also after a send that failed. sending: its answer is on its way, so nothing in it can change or be sent again.
// early: it is on the phone's saved screen, so it can be filled in but not sent until the fresh list is in.
// ponytail: drafts are kept while the page stays loaded, a few strings a question, not across a reload.
export type QuestionField = {
  kind: "radio" | "multi" | "text"
  key: string
  label: string
  hint?: string
  required?: boolean
  options?: ([string, string] | string)[]
  def?: string | null
  type?: string
  min?: number
  max?: number
}
// Base UI's Toggle takes an empty value as none, so "No answer" ('') is held in the group as this instead.
const NO_ANSWER = "\u0000"
const opt = (o: [string, string] | string) => (Array.isArray(o) ? o : [o, o])
const drafts = new Map<string, { vals: Record<string, string>; touched: Set<string> }>()

// What the daemon will accept, in words (its formSpec bounds: a multi's count, a text's length, a number's range).
const between = (lo: number | undefined, hi: number | undefined, unit: string) =>
  lo != null && hi != null ? (lo === hi ? `${lo}${unit}` : `${lo} to ${hi}${unit}`) : lo != null ? `at least ${lo}${unit}` : hi != null ? `at most ${hi}${unit}` : ""
function rule(f: QuestionField) {
  if (f.kind === "multi") return between(f.min, f.max, "") && `Pick ${between(f.min, f.max, "")}.`
  if (f.type === "number" || f.type === "integer")
    return (f.type === "integer" ? "A whole number" : "A number") + (between(f.min, f.max, "") ? `, ${between(f.min, f.max, "")}.` : ".")
  const len = between(f.min, f.max, (f.max ?? f.min) === 1 ? " character" : " characters")
  return len && `${len[0].toUpperCase()}${len.slice(1)}.`
}
// What the daemon would refuse in the reply answerContent shapes, by its own rules (chat.mjs validAnswer and fieldOk:
// a required field present, a text's length in code points, a number finite and in range, a multi's count): words for
// under each field, null where it is fine. A field left out (untouched and optional) is not checked.
function refusals(fields: QuestionField[], vals: Record<string, string>, touched: Set<string>) {
  const content: Record<string, unknown> = answerContent(fields, vals, touched)
  return fields.map((f) => {
    const v = content[f.key]
    // A required choice left unpicked is in the reply as '' (no option is ''), which the daemon refuses.
    if (f.kind === "radio" && v === "") return "Pick one."
    if (!Object.hasOwn(content, f.key)) return f.required ? "This one needs an answer." : null
    const within = (n: number) => (f.min == null || n >= f.min) && (f.max == null || n <= f.max)
    const ok =
      f.kind === "multi" ? Array.isArray(v) && within(v.length)
      : f.type === "number" ? Number.isFinite(v) && within(v as number)
      : f.type === "integer" ? Number.isInteger(v) && within(v as number)
      : f.kind === "text" ? typeof v === "string" && within([...v].length)
      : true
    return ok ? null : rule(f) || "This answer is not accepted."
  })
}
// The daemon refuses a whole answer over this many characters as JSON (chat.mjs validAnswer), whatever each field says.
const MAX_ANSWER = 16384
const tooLong = (fields: QuestionField[], vals: Record<string, string>, touched: Set<string>) =>
  JSON.stringify({ action: "accept", content: answerContent(fields, vals, touched) }).length > MAX_ANSWER
function QuestionForm({
  fields,
  unsupported,
  draft,
  sending,
  early,
  queued,
  onAnswer,
}: {
  fields: QuestionField[]
  unsupported?: boolean
  draft: string
  sending?: boolean
  early?: boolean
  queued?: boolean
  onAnswer: (vals: Record<string, string> | null, touched?: Set<string>) => void
}) {
  const [kept] = useState(() => {
    if (!drafts.has(draft))
      drafts.set(draft, {
        vals: Object.fromEntries(fields.flatMap((f, i) => (f.kind === "radio" && f.def != null ? [["f" + i, f.def]] : []))),
        touched: new Set(),
      })
    return drafts.get(draft)!
  })
  const [vals, setVals] = useState(kept.vals)
  const touched = kept.touched
  const [checked, setChecked] = useState(false)
  // patch: names to set, undefined to clear (a choice unpicked, a box unticked); field: the field's own name, touched.
  const set = (field: string, patch: Record<string, string | undefined>) => {
    touched.add(field)
    setVals((old) => {
      const next = { ...old }
      for (const [name, v] of Object.entries(patch)) {
        if (v === undefined) delete next[name]
        else next[name] = v
      }
      kept.vals = next
      return next
    })
  }
  const errors = checked ? refusals(fields, vals, touched) : []
  const long = checked && tooLong(fields, vals, touched)
  return (
    <form
      data-slot="question-form"
      className="mt-2.5 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (sending || early) return
        setChecked(true)
        if (refusals(fields, vals, touched).some(Boolean) || tooLong(fields, vals, touched)) return
        onAnswer(vals, touched)
      }}
    >
      {unsupported && (
        <p className="text-[12.5px] text-muted-foreground">P9 cannot show this form faithfully. Decline, or answer in a message.</p>
      )}
      {fields.map((f, i) => (
        <div key={f.key} role="group" aria-label={f.label} className="flex flex-col gap-1">
          <p className="text-[12.5px] text-foreground/90">
            {f.label}
            {f.required ? " *" : ""}
          </p>
          {(f.hint || rule(f)) && <p className="text-[11.5px] text-muted-foreground">{[f.hint, rule(f)].filter(Boolean).join(" ")}</p>}
          {f.kind === "text" ? (
            <Input
              name={"f" + i}
              aria-label={f.label}
              value={vals["f" + i] ?? ""}
              disabled={sending}
              aria-invalid={!!errors[i] || undefined}
              inputMode={f.type === "number" || f.type === "integer" ? "decimal" : undefined}
              onChange={(e) => set("f" + i, { ["f" + i]: e.target.value })}
              className="h-7 text-[13px]"
            />
          ) : (
            <ToggleGroup
              aria-label={f.label}
              multiple={f.kind === "multi"}
              disabled={sending}
              size="sm"
              variant="outline"
              className="flex-wrap"
              value={
                f.kind === "multi"
                  ? (f.options ?? []).map(opt).filter((_, j) => `f${i}~${j}` in vals).map(([v]) => v)
                  : "f" + i in vals ? [vals["f" + i] || NO_ANSWER] : []
              }
              onValueChange={(picked: string[]) =>
                set(
                  "f" + i,
                  f.kind === "multi"
                    ? Object.fromEntries((f.options ?? []).map(opt).map(([v], j) => [`f${i}~${j}`, picked.includes(v) ? v : undefined]))
                    : { ["f" + i]: picked[0] === NO_ANSWER ? "" : picked[0] }
                )
              }
            >
              {(f.options ?? []).map(opt).map(([v, l]) => (
                <ToggleGroupItem
                  key={v}
                  value={v || NO_ANSWER}
                  className="text-[12.5px] text-muted-foreground data-[pressed]:border-primary/70 data-[pressed]:bg-accent data-[pressed]:text-foreground"
                >
                  {l}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {errors[i] && <p className="text-[11.5px] text-destructive">{errors[i]}</p>}
        </div>
      ))}
      {long && (
        <p className="text-[11.5px] text-destructive">This answer is too long to send. Shorten the longest field and try again.</p>
      )}
      <p className="text-xs text-muted-foreground">{queued ? QUEUED_HINT : "Sending a message declines this question and sends the message instead."}</p>
      <div className="flex gap-1.5">
        {!unsupported && (
          <Button type="submit" size="sm" disabled={sending || early}>
            Submit answer
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={sending || early} onClick={() => onAnswer(null)}>
          Decline
        </Button>
      </div>
    </form>
  )
}

// A message waiting on this phone (live-store phoneQueue) goes only once the ask is answered, so a new one waits behind it.
const QUEUED_HINT = "A message sent now waits on this phone and goes once you answer this."

export { QuestionForm, QUEUED_HINT }
