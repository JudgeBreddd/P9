// An approval's card: what the agent asks to do, why, and the buttons. What does not fit is folded, and the card says so.
import * as React from "react"
import { AskCard } from "@/components/ui/ask-card"
import { flagged, isLong, opening } from "./flagged.mjs"
import { copyOf } from "./message-text"
import type { ChatMessage } from "./chat-types"

const count = (n: number, what: string) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`
const code = "mt-1.5 max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap break-words text-foreground"

// A long command or input: the lines the reason quotes, or its first ones, and how much there is in all.
function Part({ text, all, reason, what }: { text: string; all: number; reason?: string; what: string }) {
  const { places, more } = React.useMemo(() => flagged(text, reason), [text, reason])
  const lines = text.split("\n").length
  return (
    <div data-ask-part className="mt-1.5 text-xs text-muted-foreground">
      <p className="text-(--status-amber)">
        Only part of this {what} is shown: it has {all === text.length && `${count(lines, "line")} and `}{count(all, "character")}.{" "}
        {places.length ? "These are the lines the reason quotes." : reason ? "The reason quotes none of it, so these are only its first lines." : "These are only its first lines."}
      </p>
      {places.length ? places.map((p) => (
        <div key={p.from} className="mt-1.5">
          Line {p.line.toLocaleString("en-US")}
          <pre data-ask-place className={code}>{p.head}<mark className="bg-(--status-amber-bg) text-(--status-amber)">{p.hit}</mark>{p.tail}</pre>
        </div>
      )) : <pre data-ask-place className={code}>{opening(text)}</pre>}
      {more > 0 && <p className="mt-1.5">The reason’s words are in {count(more, "more place")} not listed here.</p>}
    </div>
  )
}

export default function ApprovalCard({ ask, text, eyebrow, onAnswer, children }: {
  ask: NonNullable<ChatMessage["ask"]>
  text?: string // the change or the plan, drawn above the card unless the worker's lead left it to the user
  eyebrow: string
  onAnswer?: (choice: string) => void
  children?: React.ReactNode
}) {
  const { said, why, input, more, files } = ask
  // The title is folded only when it is the command: any other title is the question itself.
  const body = input ?? (ask.isCommand ? ask.question : ""), long = isLong(body), kind = ask.isCommand ? "command" : "input"
  // An input past the daemon's limit ends in a line with its real length (askText in chat.mjs).
  const all = Number(/\n\(cut here: (\d+) characters in all\)$/.exec(body)?.[1] ?? body.length), whole = all === body.length
  // What the fold holds: all of a request the worker's lead passed on, since the card then opens with the lead's words.
  const inside = said ? [ask.question, text, why, input, more].filter(Boolean).join("\n\n") : body, what = said ? "request" : kind
  return (
    <AskCard eyebrow={eyebrow} question={said?.text ?? (long && !input ? "Run a long command?" : ask.question)} options={ask.options} onAnswer={onAnswer}>
      {why && <p data-ask-why className="mt-1.5 text-xs whitespace-pre-wrap break-words text-muted-foreground">{why}</p>}
      {long ? <Part text={body} all={all} reason={ask.reason} what={kind} /> : !said && input && <pre data-ask-input className={code}>{input}</pre>}
      {more && <pre data-ask-fields className={code}>{more}</pre>}
      {(said || long) && (
        <details data-ask-command className="mt-1.5 text-xs text-muted-foreground">
          <summary>{said && `In the words of “${said.by}”. `}{whole ? `Show the whole ${what}` : `Show the ${what}, as much as P9 kept`}</summary>
          <div className="mt-1.5 flex items-center gap-1">{copyOf(inside, `the ${what}`)} {whole ? `Copy the whole ${what}` : "Copy what P9 kept"}</div>
          <pre className={code}>{inside}</pre>
        </details>
      )}
      {!!files?.length && <p data-ask-files className="mt-1.5 text-xs break-all">{files.length === 1 ? "File" : "Files"}: {files.join(", ")}</p>}
      {!!ask.left && <p data-ask-left className="mt-1.5 text-xs text-(--status-amber)">Only the first lines of this change are shown. {count(ask.left, "more line")} left out.</p>}
      {ask.told ? <p data-ask-told className="mt-1.5 text-xs text-muted-foreground">The change is in {ask.from ? "the worker’s chat, in the step above its request" : "the step above"}.</p>
        : (ask.missing || said?.missing) && <p className="mt-1.5 text-xs text-(--status-amber)">P9 was not given all of what this would do.</p>}
      {children}
    </AskCard>
  )
}
