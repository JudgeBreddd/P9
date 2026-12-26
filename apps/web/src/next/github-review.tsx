// The PR view's own review: the chat that pushed the pull request, and the user's Approve, Request changes or Ask, sent
// to that chat, to GitHub, or both. The daemon decides everything again (pr-review.mjs); this draws it and asks first.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { cn } from "@/lib/utils"
import { ChevronDown } from "lucide-react"
import { FLAT, useKept } from "./view-frame"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { METHOD, methodName } from "../git-state.mjs"
import { MERGE_NAMES } from "./github-rows.mjs"

type Verdict = "approve" | "changes" | "ask"
type Merge = "agent" | "auto" | "me"
type Step = "github" | "auto" | "chat"
type To = "github" | "chat" | "both"
type Chat = { id: string; title: string | null; archived: boolean }
export type Review = {
  account: string; author: string | null; mine: boolean; state: string; head: string
  chat: Chat | null; how: string | null; choices: Chat[]
  reviewed: { verdict: Verdict; current: boolean } | null
  merge: Merge
  /** What the repository allows, squash first; none from a P9 too old to say. */
  methods?: string[]
  auto: { on: boolean; stale: boolean; offered: boolean; why: string | null; ended: boolean }
}
type Confirm = { token: string; account: string; repo: string; number: number; title: string; prHead: string; verdict: Verdict; note: string; merge: Merge | null; method: string | null; steps: Step[]; chatTitle: string | null }
export type ReviewAnswer = { status?: number; body?: Partial<Review> & Partial<Confirm> & { error?: string; step?: Step | "auto-off"; done?: Step[]; output?: string; held?: boolean; idle?: boolean } }

const NAME: Record<Verdict, string> = { approve: "Approve", changes: "Request changes", ask: "Ask" }
const MERGE_SAYS: Record<Merge, string> = {
  me: "The chat is told not to merge. You merge it yourself.",
  agent: "The chat is told to merge it by this repository’s own process once checks pass.",
  auto: "GitHub merges this commit once checks pass. No agent waits for it.",
}
const NO_AUTO: Record<string, string> = {
  repo: "this repository does not allow it", draft: "this is a draft", ready: "nothing is left to wait for: it can be merged now",
  conflicts: "it has conflicts", refused: "GitHub does not let this account turn it on", "no-method": "this repository allows no merge method",
}
const WHY: Record<string, string> = {
  "pr-closed": "This pull request is closed.",
  "own-pr": "GitHub doesn’t let you approve your own pull request.",
  "note-needed": "Write a note first.",
  "agent-needs-chat": "The agent can merge it only when the message goes to a chat.",
  "auto-on": "Auto-merge is on, so GitHub would merge it whatever you choose. Turn it off first.",
  "auto-stale": "Auto-merge is on for an earlier commit. Turn it off first.",
  "auto-not-offered": "Auto-merge cannot be turned on for this pull request now.",
  "method-not-allowed": "This repository does not allow that merge method now. Choose again.",
  "chat-not-offered": "That chat is not one this pull request can go to.",
  "chat-archived": "That chat is archived. Unarchive it first.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open the pull request again.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "review-unknown": "GitHub did not say whether the review was posted. Look at the pull request on GitHub before you send again.",
  "auto-unknown": "GitHub did not say whether auto-merge was turned on. Look at the pull request on GitHub before you send again.",
  "outcome-unknown": "P9 did not say whether it was sent. Look at the chat and at GitHub before you send again.",
  "handed-off": "That chat was handed off to Remote Control. Open it and take it back first.",
  busy: "Another send for this pull request is still going.",
}
const reason = (r: ReviewAnswer) => { const e = r.body?.error ?? ""; return e === "step-failed" ? `${r.body?.step === "auto-off" ? "Auto-merge could not be turned off, so it is still on" : "GitHub refused it"}: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}` : WHY[e] ?? (r.body?.step === "chat" ? `The chat did not take the message (${e || r.status}). Try again, or open the chat.` : r.status ? `P9 could not send it (${e || r.status}).` : "P9 did not answer.") }
const titled = (c: { title: string | null }) => c.title || "Untitled chat"
const DONE: Record<Step, string> = { github: "Your review is posted on GitHub.", auto: "Auto-merge is on.", chat: "The message was sent." }

// On a touch screen the pull request view's buttons keep the desktop's size, so the top stays short. An unseen rim 4px past
// each button's edge (5px from inside its 1px border) makes it easier to hit; the buttons sit 8px apart, so two rims meet
// and never overlap. A row that can come first in a scrolling panel needs pt-1, or the panel cuts the rim off.
// TAPS is TAP for every button of a row.
export const TAP = "pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-[5px]"
export const TAPS = "pointer-coarse:[&>button]:relative pointer-coarse:[&>button]:after:absolute pointer-coarse:[&>button]:after:-inset-[5px]"

function Options<T extends string>({ label, value, set, options }: { label: string; value: T; set: (v: T) => void; options: { k: T; name: string; off?: boolean }[] }) {
  return <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
    {options.map(({ k, name, off }) => <Button key={k} type="button" size="sm" role="radio" aria-checked={value === k} disabled={off} variant={value === k ? "default" : "outline"} className={TAP} onClick={() => set(k)}>{name}</Button>)}
  </div>
}

export function GithubReview({ number, repo, head, open, author, chatId, call, unarchive, openChat, refresh, found, picked }: {
  number: number
  repo: string
  /** The commit the view shows: what an approval covers. */
  head: string
  open: boolean
  author?: string
  /** The chat the view was opened from. */
  chatId: string
  /** No act: the read. */
  call: (act?: object) => Promise<ReviewAnswer>
  unarchive: (chat: string) => Promise<ReviewAnswer>
  openChat?: (chat: string) => void
  /** Reads the pull request again (it has new commits). */
  refresh: () => void
  /** This view's Ask goes to the chat it was opened from. */
  found: (same: boolean) => void
  /** The user chose its chat. */
  picked: () => void
}) {
  const [answer, setAnswer] = React.useState<ReviewAnswer | null>(null)
  const [attempt, setAttempt] = React.useState(0)
  const [verdict, setVerdict] = useKept<Verdict | null>("review-verdict", null)
  const [note, setNote] = useKept("review-note", "")
  useCantKeep(note.trim() ? "the review note you are writing" : null, "review-note")
  const [toPick, setTo] = React.useState<To | null>(null)
  const [mergePick, setMerge] = React.useState<Merge | null>(null)
  const [methodPick, setMethod] = React.useState<string | null>(null)
  const [ask, setAsk] = React.useState<Confirm | null>(null)
  const [done, setDone] = React.useState<Step[]>([])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const [moved, setMoved] = React.useState(false)
  const [sent, setSent] = React.useState<{ done: Step[]; held: boolean; idle: boolean; chat: Chat | null } | null>(null)
  const callRef = React.useRef(call)
  callRef.current = call
  React.useEffect(() => {
    let on = true
    callRef.current().then((r) => { if (on) setAnswer(r) })
    return () => { on = false }
  }, [attempt, head])
  const v = answer?.status === 200 ? answer.body as Review : null
  const same = open && !!v?.chat && v.chat.id === chatId
  React.useEffect(() => { found(same) }, [same]) // eslint-disable-line react-hooks/exhaustive-deps

  // A P9 too old for this read has no such route.
  if (answer && !v && (answer.body?.error === "daemon-outdated" || (answer.status === 404 && !answer.body?.error))) return null
  if (!v) return <div data-slot="pr-chat" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    {answer ? <><span role="alert">The chat that pushed this could not be read.</span><Button type="button" variant="outline" size="xs" className={TAP} onClick={() => { setAnswer(null); setAttempt((n) => n + 1) }}>Retry</Button></> : <span role="status">Finding its chat…</span>}
  </div>

  const chat = v.chat
  const to: To = v.mine || !chat ? (v.mine ? "chat" : "github") : toPick ?? "both"
  const toChat = to !== "github" && !!chat, toGithub = to !== "chat"
  // What will happen about merging, and why it is not what the project or the user chose.
  const autoOk = v.auto.offered || v.auto.on
  const wanted = mergePick ?? v.merge
  const merge: Merge = v.auto.on ? "auto" : (wanted === "agent" && !toChat) || (wanted === "auto" && !autoOk) ? "me" : wanted
  const methods = v.methods ?? [], method = verdict === "approve" && merge === "auto" && !v.auto.on && methods.length > 1 ? methodPick && methods.includes(methodPick) ? methodPick : methods[0] : null
  const steps = ([["auto", verdict === "approve" && merge === "auto"], ["github", toGithub], ["chat", toChat]] as [Step, boolean][]).filter(([k, on]) => on && !done.includes(k)).map(([k]) => k)
  const missing = verdict !== "approve" && !note.trim() ? "Write a note first." : to === "chat" && !chat ? "Choose a chat first." : toChat && chat!.archived ? "That chat is archived. Unarchive it first." : v.auto.stale && verdict === "approve" ? WHY["auto-stale"] : ""
  const says = (m: Merge) => m === "me" && !toChat ? "You merge it yourself." : MERGE_SAYS[m]
  const reset = () => { setVerdict(null); setNote(""); setTo(null); setMerge(null); setMethod(null); setAsk(null); setDone([]); setError(""); setMoved(false) }
  const start = (k: Verdict) => { if (verdict === k) return; setVerdict(k); setSent(null); setAsk(null); setError(""); setMoved(false) }
  const run = async (act: object) => { setBusy(true); setError(""); try { return await call(act) } catch { return {} as ReviewAnswer } finally { setBusy(false) } }
  const send = async (confirm?: Confirm) => {
    const r = await run({ act: "send", repo, prHead: head, verdict, note, ...(verdict === "approve" && { merge }), ...(method && { method }), steps, chat: toChat ? chat!.id : null, ...(confirm && { confirm: confirm.token }) })
    if (r.body?.error === "confirm-review") return setAsk(r.body as Confirm)
    setAsk(null)
    const all = [...done, ...(r.body?.done ?? [])]
    if (r.status === 200) { reset(); setSent({ done: all, held: !!r.body?.held, idle: !!r.body?.idle, chat: toChat ? chat : null }); setAttempt((n) => n + 1); return }
    setDone(all)
    if (r.body?.error === "pr-moved") setMoved(true); else setError(reason(r))
    if (r.body?.error !== "pr-moved" || r.body?.done?.length) setAttempt((n) => n + 1) // what did happen shows
  }
  const pick = async (id: string) => {
    const r = await run({ act: "pick", chat: id || null })
    if (r.status === 200) { setAnswer(r); setAsk(null); picked() } else setError(reason(r))
  }
  const act = async (p: () => Promise<ReviewAnswer>) => { setBusy(true); setError(""); const r = await p().catch(() => ({}) as ReviewAnswer); setBusy(false); if (r.status !== 200) setError(reason(r)); setAttempt((n) => n + 1) }
  const goto = (c: Chat) => <Button type="button" variant="link" size="xs" data-slot="pr-chat-open" disabled={!openChat} onClick={() => openChat?.(c.id)} className={`max-w-full min-w-0 shrink px-0 ${TAP}`}><span className="truncate">{titled(c)}</span></Button>
  const locked = done.length > 0

  return <section aria-label="Your review" className="flex flex-col gap-2">
    <div data-slot="pr-chat" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground pointer-coarse:gap-y-2">
      {chat ? <><span className="shrink-0">{v.how === "fallback" ? "Fallback chat" : "From chat"}</span>{goto(chat)}{v.how === "fallback" && <span data-slot="pr-chat-fallback">(PR chat not found)</span>}{chat.archived && <><span>(archived)</span><Button type="button" variant="outline" size="xs" disabled={busy} className={TAP} onClick={() => void act(() => unarchive(chat.id))}>Unarchive</Button></>}</>
        : <span>{v.mine ? "No chat found" : `Opened by ${v.author ?? author ?? "a deleted account"}`}</span>}
      {(v.choices.length > 0 || chat) && <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="xs" disabled={busy || locked} className={TAP} />}>{chat ? "Change chat" : "Choose a chat"}<ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72 max-w-80 min-w-44 overflow-y-auto">
          <DropdownMenuRadioGroup value={chat?.id ?? (v.how === "you" ? "" : "none yet")} onValueChange={(id) => void pick(id as string)}>
            {[...(chat && !v.choices.some((c) => c.id === chat.id) ? [chat] : []), ...v.choices].map((c) => <DropdownMenuRadioItem key={c.id} value={c.id} closeOnClick><span className="truncate">{titled(c)}</span></DropdownMenuRadioItem>)}
            <DropdownMenuRadioItem value="" closeOnClick>None of these</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>}
      {v.reviewed && <span data-slot="pr-reviewed" className={v.reviewed.current && v.reviewed.verdict === "approve" ? "text-success" : ""}>
        {v.reviewed.verdict === "approve" ? (v.reviewed.current ? "You approved this" : "You approved an earlier commit") : v.reviewed.current ? "You requested changes" : "You requested changes on an earlier commit"}</span>}
      {v.auto.on && <span data-slot="pr-auto" className="flex items-center gap-1">{v.auto.stale ? "Auto-merge is on for an earlier commit" : "Auto-merge is on"}
        <Button type="button" variant="outline" size="xs" disabled={busy} className={TAP} onClick={() => void act(() => call({ act: "auto-off", repo }))}>Turn off</Button></span>}
      {v.auto.ended && open && <span data-slot="pr-auto-ended">Auto-merge was turned off: new commits came after your approval.</span>}
    </div>
    {open && !verdict && <div data-slot="pr-verdicts" className={`flex flex-wrap gap-2 ${TAPS}`}>
      {/* Your own with no chat: GitHub refuses your approval and nobody else would hear it. */}
      {(Object.keys(NAME) as Verdict[]).filter((k) => k !== "approve" || !v.mine || !!chat).map((k) => <Button key={k} type="button" size="sm" variant={k === "approve" ? "default" : "outline"} onClick={() => start(k)}>{NAME[k]}</Button>)}
    </div>}
    {sent && <p role="status" data-slot="pr-sent" className="flex flex-wrap items-center gap-x-1 text-sm">
      {sent.done.filter((k) => k !== "chat").map((k) => <span key={k}>{DONE[k]}</span>)}
      {sent.chat && <><span>Sent to</span>{goto(sent.chat)}{sent.held && <span className="text-muted-foreground">It is working, so the message waits in its queue.</span>}{sent.idle && <span className="text-destructive">Its agent did not start. Open the chat to see why.</span>}</>}
    </p>}
    {verdict && open && <section aria-label={NAME[verdict]} data-slot="pr-review-box" className={cn("flex max-h-[60dvh] flex-col gap-3 overflow-y-auto rounded-lg border border-border p-3 text-sm", FLAT)}>
      {ask ? <>
        <p>{ask.steps.includes("github") ? <>Post this review on GitHub as <b>{ask.account}</b>: <b>{NAME[ask.verdict]}</b></> : <>Turn on auto-merge as <b>{ask.account}</b></>} on #{ask.number} <span className="wrap-anywhere">{ask.title}</span> in <b>{ask.repo}</b>, commit <code>{ask.prHead.slice(0, 7)}</code>.</p>
        {ask.note.trim() ? <blockquote data-slot="pr-review-words" className="border-l-2 border-border pl-3 whitespace-pre-wrap wrap-anywhere">{ask.note}</blockquote> : <p className="text-muted-foreground">No note.</p>}
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {ask.steps.includes("github") && <li>Everyone who can see the pull request can read it.</li>}
          {ask.steps.includes("auto") && <li>GitHub will merge that commit ({(METHOD as Record<string, string>)[ask.method?.toLowerCase() ?? ""] ?? ask.method}) once checks pass. P9 turns auto-merge off if new commits come.</li>}
          {ask.merge && ask.merge !== "auto" && <li>{says(ask.merge)}</li>}
          {ask.verdict === "changes" && v.auto.on && <li>Auto-merge is turned off first.</li>}
          {ask.steps.includes("chat") && <li>The same words go to the chat {ask.chatTitle || "Untitled chat"}.</li>}
        </ul>
        <div className={`flex gap-2 ${TAPS}`}>
          <Button type="button" size="sm" disabled={busy} onClick={() => void send(ask)}>{busy ? "Sending…" : "Confirm and send"}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAsk(null)}>Back</Button>
        </div>
      </> : <>
        <p className="font-medium">{NAME[verdict]} #{number} at <code>{head.slice(0, 7)}</code></p>
        {locked && <p role="status" data-slot="pr-review-done">{done.map((k) => DONE[k]).join(" ")} That will not be done twice.</p>}
        {!v.mine && chat && !locked && <Options<To> label="Where it goes" value={to} set={setTo} options={[{ k: "both", name: "Both" }, { k: "github", name: "GitHub" }, { k: "chat", name: "The chat" }]} />}
        <p data-slot="pr-review-to" className="text-xs text-muted-foreground">
          {toGithub && !done.includes("github") && <>Posts a review on GitHub as {v.account}. Everyone who can see the pull request can read it. </>}
          {toChat && <>Goes to the chat <span className="text-foreground">{titled(chat!)}</span>. </>}
          {v.mine && "GitHub doesn’t let you approve your own PR, so nothing is posted there."}
          {verdict === "changes" && v.auto.on && " Auto-merge is turned off first."}
        </p>
        <Textarea aria-label="Your note" rows={3} maxLength={20000} className="max-h-60 shrink-0" autoFocus disabled={busy || locked} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={verdict === "approve" ? "A note, if you want one" : verdict === "changes" ? "What should change?" : "What do you want to know?"} />
        {verdict === "approve" && <div data-slot="pr-merge-choice" className="flex flex-col gap-1.5">
          <Options<Merge> label="Who merges" value={merge} set={setMerge} options={(MERGE_NAMES as [Merge, string][]).map(([k, name]) => ({ k, name, off: v.auto.on ? k !== "auto" : k === "agent" ? !toChat : k === "auto" ? !autoOk : false }))} />
          {method && <>
            <span aria-hidden="true" className="text-xs text-muted-foreground">How it merges</span>
            <Options label="How it merges" value={method} set={setMethod} options={methods.map((k) => ({ k, name: methodName(k.toLowerCase()) }))} />
          </>}
          <p className="text-xs text-muted-foreground">{v.auto.on ? "Auto-merge is already on: GitHub merges this once checks pass. Turn it off above to choose." : says(merge)}
            {!autoOk && v.auto.why && ` Auto-merge is not offered: ${NO_AUTO[v.auto.why] ?? v.auto.why}.`}</p>
        </div>}
        {moved && <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive"><span>New commits came since you opened this. {locked ? "Nothing more was sent." : "Nothing was sent."}</span>
          <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => { setMoved(false); setDone([]); refresh() }}>Refresh</Button></div>}
        <div className={`flex flex-wrap items-center gap-2 ${TAPS}`}>
          <Button type="button" size="sm" disabled={busy || moved || !!missing || !steps.length} onClick={() => void send()}>{busy ? "Sending…" : locked ? "Send the rest" : steps.some((k) => k !== "chat") ? "Send…" : "Send"}</Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}>Cancel</Button>
          {missing && <span className="text-xs text-muted-foreground">{missing}</span>}
        </div>
      </>}
    </section>}
    {error && <p role="alert" data-slot="pr-review-error" className="text-sm text-destructive wrap-anywhere">{error}</p>}
  </section>
}
