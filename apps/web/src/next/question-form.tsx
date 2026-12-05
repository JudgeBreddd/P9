import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

// A question the agent asked as a form (chat-events.mjs keeps its fields): one choice, several, or text, drawn inside
// its AskCard. Values are named as the old screen's form names them (f<i>; a multi's boxes f<i>~<j>, there when ticked),
// so one function (chat-events.mjs answerContent) shapes the reply for both. touched: the fields the user changed (an
// untouched optional field is left out). onAnswer(null) declines. A form P9 cannot show faithfully (unsupported) can
// only be declined or answered in a message. ponytail: typed values live in this card, so switching chats clears them.
export type QuestionField = {
  kind: "radio" | "multi" | "text"
  key: string
  label: string
  hint?: string
  required?: boolean
  options?: ([string, string] | string)[]
  def?: string | null
}
const opt = (o: [string, string] | string) => (Array.isArray(o) ? o : [o, o])

function QuestionForm({
  fields,
  unsupported,
  onAnswer,
}: {
  fields: QuestionField[]
  unsupported?: boolean
  onAnswer: (vals: Record<string, string> | null, touched?: Set<string>) => void
}) {
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.flatMap((f, i) => (f.kind === "radio" && f.def != null ? [["f" + i, f.def]] : [])))
  )
  const [touched] = useState(() => new Set<string>())
  // patch: names to set, undefined to clear (a choice unpicked, a box unticked); field: the field's own name, touched.
  const set = (field: string, patch: Record<string, string | undefined>) => {
    touched.add(field)
    setVals((old) => {
      const next = { ...old }
      for (const [name, v] of Object.entries(patch)) {
        if (v === undefined) delete next[name]
        else next[name] = v
      }
      return next
    })
  }
  return (
    <form
      data-slot="question-form"
      className="mt-2.5 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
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
          {f.hint && <p className="text-[11.5px] text-muted-foreground">{f.hint}</p>}
          {f.kind === "text" ? (
            <Input
              name={"f" + i}
              aria-label={f.label}
              value={vals["f" + i] ?? ""}
              onChange={(e) => set("f" + i, { ["f" + i]: e.target.value })}
              className="h-7 text-[13px]"
            />
          ) : (
            <ToggleGroup
              aria-label={f.label}
              multiple={f.kind === "multi"}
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
        </div>
      ))}
      <p className="text-[11.5px] text-muted-foreground">Sending a message declines this question and sends the message instead.</p>
      <div className="flex gap-1.5">
        {!unsupported && (
          <Button type="submit" size="sm">
            Submit answer
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => onAnswer(null)}>
          Decline
        </Button>
      </div>
    </form>
  )
}

export { QuestionForm }
