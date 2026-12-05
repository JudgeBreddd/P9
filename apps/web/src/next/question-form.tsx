import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

// A question the agent asked as a form (chat-events.mjs keeps its fields): one choice, several, or text, drawn inside
// its AskCard. Values are named as the old screen's form names them (f<i>; a multi's boxes f<i>~<j>, there when ticked),
// so one function (chat-events.mjs answerContent) shapes the reply for both. touched: the fields the user changed (an
// untouched optional field is left out). onAnswer(null) declines. A form P9 cannot show faithfully (unsupported) can
// only be declined or answered in a message. draft: the card's ID with its question and field keys (an agent restarted
// may number a new question's request as an old one's); what was picked and typed is kept under it, so a chat switch and
// back finds it as left, until it is sent or declined. sending: its answer is on its way, so nothing in it can change or be sent again.
// ponytail: drafts are kept while the page is open (a few strings a question), not across a reload.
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
const opt = (o: [string, string] | string) => (Array.isArray(o) ? o : [o, o])
const drafts = new Map<string, { vals: Record<string, string>; touched: Set<string> }>()

// What the daemon will accept, in words (its formSpec bounds: a multi's count, a text's length, a number's range).
const between = (lo: number | undefined, hi: number | undefined, unit: string) =>
  lo != null && hi != null ? (lo === hi ? `${lo}${unit}` : `${lo} to ${hi}${unit}`) : lo != null ? `at least ${lo}${unit}` : hi != null ? `at most ${hi}${unit}` : ""
function rule(f: QuestionField) {
  if (f.kind === "multi") return between(f.min, f.max, "") && `Pick ${between(f.min, f.max, "")}.`
  if (f.type === "number" || f.type === "integer")
    return (f.type === "integer" ? "A whole number" : "A number") + (between(f.min, f.max, "") ? `, ${between(f.min, f.max, "")}.` : ".")
  const len = between(f.min, f.max, " characters")
  return len && `${len[0].toUpperCase()}${len.slice(1)}.`
}
// The first field the daemon would refuse, as words for under it; null when the answer can go. An untouched optional
// field is left out of the reply (answerContent), so it is not checked.
function wrong(f: QuestionField, i: number, vals: Record<string, string>, touched: Set<string>) {
  if (f.kind === "radio") return f.required && !vals["f" + i] ? "Pick one." : null
  if (f.kind === "multi") {
    const n = (f.options ?? []).filter((_, j) => `f${i}~${j}` in vals).length
    if (!f.required && !n && !touched.has("f" + i)) return null
    return (f.min != null && n < f.min) || (f.max != null && n > f.max) ? rule(f) : null
  }
  const v = vals["f" + i] ?? ""
  if (!v) return f.required ? "This one needs an answer." : null
  if (f.type === "number" || f.type === "integer") {
    const x = Number(v)
    const ok = v.trim() !== "" && Number.isFinite(x) && (f.type !== "integer" || Number.isInteger(x))
    return !ok || (f.min != null && x < f.min) || (f.max != null && x > f.max) ? rule(f) : null
  }
  return (f.min != null && v.length < f.min) || (f.max != null && v.length > f.max) ? rule(f) : null
}

function QuestionForm({
  fields,
  unsupported,
  draft,
  sending,
  onAnswer,
}: {
  fields: QuestionField[]
  unsupported?: boolean
  draft: string
  sending?: boolean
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
  const errors = fields.map((f, i) => (checked ? wrong(f, i, vals, touched) : null))
  return (
    <form
      data-slot="question-form"
      className="mt-2.5 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (sending) return
        setChecked(true)
        if (fields.some((f, i) => wrong(f, i, vals, touched))) return
        drafts.delete(draft)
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
                  : "f" + i in vals ? [vals["f" + i]] : []
              }
              onValueChange={(picked: string[]) =>
                set(
                  "f" + i,
                  f.kind === "multi"
                    ? Object.fromEntries((f.options ?? []).map(opt).map(([v], j) => [`f${i}~${j}`, picked.includes(v) ? v : undefined]))
                    : { ["f" + i]: picked[0] }
                )
              }
            >
              {(f.options ?? []).map(opt).map(([v, l]) => (
                <ToggleGroupItem
                  key={v}
                  value={v}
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
      <p className="text-[11.5px] text-muted-foreground">To answer in a message instead, decline first, then send it.</p>
      <div className="flex gap-1.5">
        {!unsupported && (
          <Button type="submit" size="sm" disabled={sending}>
            Submit answer
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => (drafts.delete(draft), onAnswer(null))}>
          Decline
        </Button>
      </div>
    </form>
  )
}

export { QuestionForm }
