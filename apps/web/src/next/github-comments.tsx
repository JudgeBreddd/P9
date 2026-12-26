// The PR view's Comments tab with its own read (pr-comments.mjs): review threads with Reply and Resolve, the other
// comments by time, a 👍 on each, and a box for a new one. An issue has the same without threads. Nothing here reaches
// a chat or a review.
import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { ThumbsUp } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { FLAT } from "./view-frame"
import { TAP, TAPS } from "./github-review"

/** up: GitHub's count of 👍 and whether the account's own is on; null where it may leave none. */
export type Said = { id: string; body: string; author: string; association: string | null; at: string | null; up: { count: number; mine: boolean } | null; pending?: boolean; state?: string | null }
type Thread = { id: string; path: string; line: number | null; resolved: boolean; outdated: boolean; canReply: boolean; canResolve: boolean; missing: number; comments: Said[] }
type Talk = { repo: string; account: string; locked: boolean; comments: Said[]; reviews: Said[]; threads: Thread[]; missing: { comments: number; reviews: number; threads: number } }
export type CommentsAnswer = { status?: number; body?: Partial<Talk> & { error?: string; output?: string; pending?: boolean } }

const WHY: Record<string, string> = {
  "account-changed": "This machine is signed in to GitHub as someone else now, so nothing was sent. Check the name below, then send it again.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open it again.",
  "github-reference-unavailable": "GitHub could not find this, or the current login cannot read it.",
  "not-in-this-one": "GitHub no longer has that comment or thread here.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "post-unknown": "GitHub did not say whether it was posted. Look on GitHub before you send it again.",
  "act-unknown": "GitHub did not say whether that went through.",
  "outcome-unknown": "P9 did not say whether it was sent. Look on GitHub before you send it again.",
  busy: "Another send here is still going.",
}
const reason = (r: CommentsAnswer) => { const e = r.body?.error ?? ""; return e === "github-refused" ? `GitHub refused it: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}` : WHY[e] ?? (r.status ? `P9 could not send it (${e || r.status}).` : "P9 did not answer.") }
const STATE: Record<string, string> = { APPROVED: "Approved", CHANGES_REQUESTED: "Requested changes", DISMISSED: "Dismissed" }
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

// The words not posted yet, and whether they are on their way, by place (repository, number and thread). Kept outside
// the view, so closing it, a failed read or a fold neither loses them nor lets them go twice.
type Kept = { text: string; busy: boolean }
const NONE: Kept = { text: "", busy: false }, kept = new Map<string, Kept>(), watchers = new Set<() => void>()
cantKeep.add(() => ([...kept.values()].some((k) => k.text.trim()) ? "the GitHub comment you are writing" : null))
let landed = 0 // posts that ended after their view was closed, however they ended: a view opened meanwhile reads again
const tell = () => watchers.forEach((f) => f())
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f) } }
const keep = (at: string, now: Partial<Kept>) => { const k = { ...(kept.get(at) ?? NONE), ...now }; if (k.text || k.busy) kept.set(at, k); else kept.delete(at); tell() }

function Write({ at, label, verb, as, post, always, children }: { at: string; label: string; verb: string; as: [account: string, repo: string]; post: () => Promise<void>; always?: boolean; children?: React.ReactNode }) {
  const { text, busy } = React.useSyncExternalStore(watch, () => kept.get(at) ?? NONE)
  return <div className="flex flex-col gap-1.5">
    <Textarea aria-label={label} placeholder={`${label}…`} rows={1} maxLength={65536} className="max-h-60 min-h-9 shrink-0" disabled={busy} value={text} onChange={(e) => keep(at, { text: e.target.value })} />
    <div className={`flex flex-wrap items-center gap-2 ${TAPS}`}>
      <Button type="button" variant="outline" size="sm" disabled={busy || !text.trim()} onClick={() => void post()}>{busy ? "Posting…" : verb}</Button>
      {children}
      {(always || !!text.trim()) && <span data-slot="posts-as" className="min-w-0 text-xs wrap-anywhere text-muted-foreground">Posts as <b className="font-medium text-foreground">{as[0]}</b> on {as[1]}</span>}
    </div>
  </div>
}

export function GithubComments({ where, pull, call, stamp, refresh, jump, card, flat, onRead }: {
  /** The repository and number, as in owner/name#1. */
  where: string
  pull: boolean
  /** No act: the read. */
  call: (act?: object) => Promise<CommentsAnswer>
  /** A new number reads it again. */
  stamp: number
  /** Something was posted: the view's own read (Fix findings, the tab's count) is out of date. */
  refresh: () => void
  jump?: (at: string) => void
  /** One comment as the view draws it, with the comments after it and what goes at the end of its first line. */
  card: (c: Said, later: Said[], end: React.ReactNode) => React.ReactNode
  /** The view's own flat list: what shows when this read is not there. */
  flat: React.ReactNode
  /** What it read, and whether some was left out; null when the read is not there. */
  onRead: (read: { comments: Said[]; cut: boolean; old: boolean } | null) => void
}) {
  const [answer, setAnswer] = React.useState<CommentsAnswer | null>(null)
  const [old, setOld] = React.useState(false)
  const [errors, setErrors] = React.useState<Record<string, string>>({})
  const [going, setGoing] = React.useState<string[]>([])
  const [folded, setFolded] = React.useState(true)
  const callRef = React.useRef(call), up = React.useRef(true), reads = React.useRef(0)
  callRef.current = call
  React.useEffect(() => { up.current = true; return () => { up.current = false } }, [])
  const load = async () => {
    const mine = ++reads.current, r = await callRef.current().catch(() => ({}) as CommentsAnswer)
    if (!up.current || mine !== reads.current) return
    setAnswer((was) => r.status === 200 || was?.status !== 200 ? r : was); setOld(r.status !== 200)
  }
  const again = React.useSyncExternalStore(watch, () => landed)
  React.useEffect(() => { void load() }, [stamp, again]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = answer?.status === 200 ? answer.body as Talk : null
  const all = React.useMemo(() => v ? [...v.comments, ...v.reviews, ...v.threads.flatMap((t) => t.comments)].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "")) : [], [v])
  React.useEffect(() => { if (answer) onRead(v && { comments: all, old, cut: v.missing.comments + v.missing.reviews + v.missing.threads > 0 || v.threads.some((t) => t.missing > 0) }) }, [answer, old]) // eslint-disable-line react-hooks/exhaustive-deps

  // What the view already has stays readable while this is on its way.
  if (!answer) return <><p role="status" className="mb-2 text-xs text-muted-foreground">Reading replies and threads…</p>{flat}</>
  if (!v) return <>
    {/* A P9 too old for this read has no such route: the list alone. */}
    {!(answer.body?.error === "daemon-outdated" || (answer.status === 404 && !answer.body?.error)) && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>{WHY[answer.body?.error ?? ""] ?? "GitHub did not answer."} Reply, Resolve and Comment are not available.</span>
      <Button type="button" variant="outline" size="xs" className={TAP} onClick={() => { setAnswer(null); void load() }}>Retry</Button></div>}
    {flat}
  </>

  const say = (key: string, why: string) => setErrors((e) => ({ ...e, [key]: why }))
  // One act on GitHub: true when it is done. What went wrong is said beside key, or in a toast once the view is closed.
  const run = async (key: string, act: object, what: string) => {
    say(key, "")
    const r = await call({ ...act, repo: v.repo, account: v.account }).catch(() => ({}) as CommentsAnswer)
    if (r.status === 200) { if (r.body?.pending) say(key, "GitHub added it to a review you have not finished. Others see it once you submit that review on GitHub."); return true }
    if (!up.current) toast.add({ title: `${what} did not go through`, description: reason(r), type: "error" })
    else { say(key, reason(r)); if (["account-changed", "not-in-this-one", "post-unknown", "act-unknown", "outcome-unknown"].includes(r.body?.error ?? "")) void load() }
    return false
  }
  const post = async (key: string, act: object, what: string) => {
    const at = where + key, k = kept.get(at)
    if (!k || k.busy) return
    keep(at, { busy: true })
    const ok = await run(key, { ...act, text: k.text }, what)
    if (ok) keep(at, { text: "" }) // before the read: what is posted is never in the box again
    if (!up.current) landed++; else if (ok) { await load(); refresh() }
    keep(at, { busy: false })
  }
  const hold = async (key: string, f: () => Promise<void>) => { setGoing((g) => [...g, key]); await f(); setGoing((g) => g.filter((k) => k !== key)) }
  // His 👍 shows at once and goes back if GitHub refuses it.
  const mark = (id: string, on: boolean) => {
    const one = <C extends Said>(c: C): C => c.id === id && c.up && c.up.mine !== on ? { ...c, up: { mine: on, count: Math.max(0, c.up.count + (on ? 1 : -1)) } } : c
    setAnswer((a) => { const t = a?.body as Talk; return { ...a, body: { ...t, comments: t.comments.map(one), reviews: t.reviews.map(one), threads: t.threads.map((x) => ({ ...x, comments: x.comments.map(one) })) } } })
  }
  const like = (c: Said) => hold(c.id, async () => { const on = !c.up!.mine; mark(c.id, on); mark(c.id, await run(c.id, { act: "like", comment: c.id, on }, "Your 👍") ? on : !on) })
  const oops = (key: string) => errors[key] ? <p role="alert" data-slot="comment-error" className="text-sm text-destructive wrap-anywhere">{errors[key]}</p> : null
  const tip = pull ? "Agree with this comment. Does not approve the PR." : "Agree with this comment."
  const one = (c: Said) => <div key={c.id} data-comment={c.id} className="flex flex-col gap-1">
    {card(c, all.slice(all.indexOf(c) + 1), <>
      {c.pending ? <span>Not submitted yet</span> : c.state && STATE[c.state] && <span data-slot="review-state">{STATE[c.state]}</span>}
      {c.up && <Tooltip><TooltipTrigger render={<Button type="button" variant="ghost" size="xs" aria-label={`${tip} ${c.up.count} so far.`} aria-pressed={c.up.mine} disabled={going.includes(c.id)}
        className={cn("pointer-coarse:h-9 pointer-coarse:min-w-9", c.up.mine && "text-link")} onClick={() => void like(c)} />}>
        <ThumbsUp aria-hidden="true" className={c.up.mine ? "fill-current" : ""} />{c.up.count > 0 && <span className="tabular-nums">{c.up.count}</span>}
      </TooltipTrigger><TooltipContent>{tip}</TooltipContent></Tooltip>}
    </>)}
    {oops(c.id)}
  </div>
  const as: [string, string] = [v.account, v.repo]
  const thread = (t: Thread) => {
    const at = t.line ? `${t.path}:${t.line}` : t.path
    const settle = <Button type="button" variant="ghost" size="sm" disabled={!t.canResolve || going.includes(t.id)}
      onClick={() => void hold(t.id, async () => { if (await run(t.id, { act: "resolve", thread: t.id, on: !t.resolved }, t.resolved ? "Unresolve" : "Resolve") && up.current) await load() })}>{t.resolved ? "Unresolve" : "Resolve"}</Button>
    return <section key={t.id} data-slot="review-thread" data-thread={t.id} aria-label={`Thread on ${at}`} className={cn("flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-2", FLAT)}>
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {jump ? <Button type="button" variant="ghost" size="xs" className="h-auto min-w-0 shrink p-0 font-mono text-link" onClick={() => jump(at)}><span className="truncate">{at}</span></Button> : <span className="font-mono wrap-anywhere">{at}</span>}
        {t.resolved && <span className="text-success">Resolved</span>}{t.outdated && <span>Outdated</span>}
      </p>
      {t.missing > 0 && <p className="text-xs text-muted-foreground">{t.missing} earlier {t.missing === 1 ? "reply" : "replies"} not shown. Open on GitHub shows them.</p>}
      {t.comments.map(one)}
      {t.canReply ? <Write label="Reply" verb="Reply" as={as} at={where + t.id} post={() => post(t.id, { act: "reply", thread: t.id }, "Your reply")}>{settle}</Write>
        : <div className={`flex flex-wrap items-center gap-2 ${TAPS}`}>{settle}<span className="text-xs text-muted-foreground">GitHub does not let {v.account} reply here.</span></div>}
      {!t.canResolve && <p className="text-xs text-muted-foreground">GitHub does not let {v.account} {t.resolved ? "unresolve" : "resolve"} this: it takes the pull request’s author or write access.</p>}
      {oops(t.id)}
    </section>
  }
  const open = v.threads.filter((t) => !t.resolved), done = v.threads.filter((t) => t.resolved), older = [v.missing.comments && many(v.missing.comments, "older comment"), v.missing.reviews && many(v.missing.reviews, "older review")].filter(Boolean).join(" and ")
  const shown = [...[...v.comments, ...v.reviews].map((c) => ({ at: c.at, el: () => one(c) })), ...open.map((t) => ({ at: t.comments[0]?.at, el: () => thread(t) }))].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))
  return <div data-slot="github-comments" className="flex flex-col gap-2">
    {old && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive"><span>GitHub could not be read again: this may be out of date.</span><Button type="button" variant="outline" size="xs" className={TAP} onClick={() => void load()}>Retry</Button></div>}
    {older && <p className="text-xs text-muted-foreground">{older} not shown. Open on GitHub shows them.</p>}
    {v.missing.threads > 0 && <p className="text-xs text-muted-foreground">{many(v.missing.threads, "older thread")} not shown, so some may still be open. Open on GitHub shows them.</p>}
    {!all.length && !older && !v.missing.threads && <p className="text-muted-foreground">No comments.</p>}
    {shown.map((x) => x.el())}
    {done.length > 0 && <Button type="button" variant="ghost" size="sm" data-slot="resolved-threads" aria-expanded={!folded} className={`self-start ${TAP}`} onClick={() => setFolded(!folded)}>{folded ? "Show" : "Hide"} {many(done.length, "resolved thread")}</Button>}
    {!folded && done.map(thread)}
    <section aria-label="New comment" className="flex flex-col gap-1.5 pt-1">
      {v.locked && <p className="text-xs text-muted-foreground">This conversation is locked. GitHub takes comments only from people with write access.</p>}
      <Write label="Comment" verb="Comment" as={as} always at={where} post={() => post("", { act: "comment" }, "Your comment")} />
      {oops("")}
    </section>
  </div>
}
