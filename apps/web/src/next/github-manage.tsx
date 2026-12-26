// The PR view's own managing: how far the branch is behind and Update branch, Continue for the chat it belongs to, and
// labels, people, draft or ready, close and reopen. The daemon decides everything again (pr-manage.mjs); this draws it
// and asks first where it cannot be taken back.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { cn } from "@/lib/utils"
import { createPortal } from "react-dom"
import { ChevronDown } from "lucide-react"
import { FLAT, useKept } from "./view-frame"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { TAP, TAPS } from "./github-review"

type Chat = { id: string; title: string | null; archived: boolean }
type Label = { name: string; color: string | null }
type Method = "MERGE" | "REBASE"
export type Manage = {
  account: string; state: string; draft: boolean; head: string; author: string | null; base: string
  /** null: GitHub did not say (its base branch is gone). */
  ahead?: number | null
  behind: number | null
  conflicts: boolean
  labels: Label[]; assignees: string[]; reviewers: string[]; teams: string[]
  choices: { labels: Label[]; people: string[] }
  can: { triage: boolean; edit: boolean; close: boolean; reopen: boolean; branch: boolean }
  chat: Chat | null
  /** Continue's words, to change before they go. */
  text: string
}
type Confirm = { act: "close" | "update"; token: string; account: string; repo: string; number: number; title: string; method?: Method; base?: string; behind?: number }
export type ManageAnswer = { status?: number; body?: Omit<Partial<Manage>, "chat"> & Partial<Confirm> & { error?: string; output?: string; done?: string; told?: Chat[]; held?: boolean; idle?: boolean; chat?: Chat | null } }

const titled = (c?: Chat | null) => c?.title || "Untitled chat"
const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`
const WHY: Record<string, string> = {
  "not-allowed": "This GitHub account may not do that here.",
  "not-offered": "The repository no longer offers that. The list is read again.",
  "not-assigned": "GitHub said yes but did not assign them: they may have no access to this repository.",
  "pr-closed": "This pull request is closed.",
  "pr-moved": "New commits came since you opened this, so nothing was done. It is read again.",
  "pr-conflicts": "It has conflicts now, so its branch was not updated.",
  "not-behind": "Its branch is up to date already.",
  "chat-not-offered": "Its chat changed, so nothing was sent. Look at the chat named here and send again.",
  "chat-archived": "That chat is archived. Unarchive it first.",
  "handed-off": "That chat was handed off to Remote Control. Open it and take it back first.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open the pull request again.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "manage-unknown": "GitHub did not say whether it was done. What it says now is shown here.",
  "outcome-unknown": "P9 did not say whether it was done. Look at the pull request, and at the chat, before you try again.",
  busy: "Something else is still being done to this pull request.",
}
const reason = (r: ManageAnswer) => { const e = r.body?.error ?? ""
  return e === "step-failed" ? `GitHub refused it: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}`
    : e === "chat-working" ? `The chat ${titled(r.body?.chat)} is working on this branch, and a rebase would pull its commits from under it. Wait for it, or use Update branch.`
    : WHY[e] ?? (r.status ? `P9 could not do it (${e || r.status}).` : "P9 did not answer.") }

export function Many({ label, now, all, off, set }: { label: string; now: string[]; all: Label[]; off: boolean; set: (name: string, on: boolean) => void }) {
  const listed = [...all, ...now.filter((n) => !all.some((a) => a.name === n)).map((name) => ({ name, color: null }))]
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className={`max-w-full min-w-0 ${TAP}`} />}>
      <span className="shrink-0 text-muted-foreground">{label}</span><span className="truncate">{now.join(", ") || "None"}</span><ChevronDown aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="max-h-72 max-w-80 min-w-44 overflow-y-auto bg-popover">
      {listed.length ? listed.map((l) => <DropdownMenuCheckboxItem key={l.name} checked={now.includes(l.name)} disabled={off} closeOnClick className="pointer-coarse:min-h-11" onCheckedChange={(on) => set(l.name, on)}>
        {l.color && <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: `#${l.color}` }} />}<span className="truncate">{l.name}</span>
      </DropdownMenuCheckboxItem>) : <p className="px-2 py-1.5 text-sm text-muted-foreground">The repository has none.</p>}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function GithubManage({ repo, head, state, carryOn, call, unarchive, openChat, refresh, startChat, onBranch, spot }: {
  repo: string
  /** The commit the view shows: what Update branch covers. */
  head: string
  state: string
  /** Opened by a stalled row's Continue: that box is open. */
  carryOn?: boolean
  /** No act: the read. */
  call: (act?: object) => Promise<ManageAnswer>
  unarchive: (chat: string) => Promise<{ status?: number }>
  openChat?: (chat: string) => void
  /** Reads the pull request again. */
  refresh: () => void
  /** Work on PR; none while that is on its way. */
  startChat?: () => void
  /** Reports ahead/behind base back to the PR header so it reuses this read without duplicating GraphQL calls. */
  onBranch?: (info: { ahead: number | null; behind: number | null; base: string }) => void
  /** Where Merge stands in the row above: a draft's Ready for review goes there. */
  spot?: HTMLElement | null
}) {
  const [answer, setAnswer] = React.useState<ManageAnswer | null>(null)
  const [attempt, setAttempt] = React.useState(0)
  const [box, setBox] = useKept<"" | "chat" | "more">("manage-box", carryOn ? "chat" : "")
  const [words, setWords] = useKept<string | null>("manage-words", null) // as edited
  useCantKeep(words?.trim() ? "the message to a pull request's chat" : null, "manage-words")
  const [ask, setAsk] = React.useState<Confirm | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const [said, setSaid] = React.useState<{ words: string; chats: Chat[]; after?: string } | null>(null)
  const callRef = React.useRef(call), later = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  callRef.current = call
  React.useEffect(() => {
    let on = true
    void callRef.current().then((r) => { if (on) setAnswer((was) => r.status !== 200 && was?.status === 200 ? was : r) })
    return () => { on = false }
  }, [attempt, head, state])
  React.useEffect(() => () => clearTimeout(later.current), [])
  const v = answer?.status === 200 && answer.body?.can ? answer.body as Manage : null
  const onBranchRef = React.useRef(onBranch)
  onBranchRef.current = onBranch
  React.useEffect(() => {
    if (v) onBranchRef.current?.({ ahead: v.ahead ?? null, behind: v.behind, base: v.base })
  }, [v?.ahead, v?.behind, v?.base]) // eslint-disable-line react-hooks/exhaustive-deps

  // A P9 too old for this read has no such route.
  if (answer && !v && (answer.body?.error === "daemon-outdated" || (answer.status === 404 && !answer.body?.error))) return null
  if (!v) return <div data-slot="pr-manage" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    {answer ? <><span role="alert">Its labels, people and branch could not be read.</span><Button type="button" variant="outline" size="xs" className={TAP} onClick={() => { setAnswer(null); setAttempt((n) => n + 1) }}>Retry</Button></> : <span role="status">Reading its branch and people…</span>}
  </div>

  const open = v.state === "OPEN", chat = v.chat, text = words ?? v.text
  const again = () => { setAttempt((n) => n + 1); refresh() }
  const run = async (act: { act: string; [more: string]: unknown }, confirm?: Confirm) => {
    setBusy(true); setError(""); setSaid(null)
    const r = await call({ ...act, repo, ...(confirm && { confirm: confirm.token }) }).catch(() => ({}) as ManageAnswer)
    setBusy(false)
    if (r.body?.error === "confirm-manage") { setAsk(r.body as Confirm); return }
    setAsk(null)
    if (r.status !== 200) setError(reason(r))
    else if (act.act === "continue") {
      setBox(""); setWords(null)
      setSaid({ words: "Sent to", chats: chat ? [chat] : [], after: r.body?.held ? "It is working, so the message waits in its queue." : r.body?.idle ? "Its agent did not start. Open the chat to see why." : undefined })
      return
    } else if (act.act === "update") {
      const told = r.body?.told ?? []
      setSaid({ words: `GitHub is updating the branch, and its checks run again.${told.length ? " Told to fetch it first:" : ""}`, chats: told })
      later.current = setTimeout(again, 5000) // GitHub may finish after it answered
    }
    if (["label", "assignee", "reviewer"].includes(act.act)) setAttempt((n) => n + 1); else again()
  }
  const update = (method: Method) => ({ act: "update", method, prHead: head })
  const goto = (c: Chat) => <Button key={c.id} type="button" variant="link" size="xs" disabled={!openChat} onClick={() => openChat?.(c.id)} className={`max-w-full min-w-0 shrink px-0 ${TAP}`}><span className="truncate">{titled(c)}</span></Button>
  const toggle = (k: "chat" | "more") => { setBox(box === k ? "" : k); setAsk(null); setError(""); setSaid(null) }
  const setIn = (act: string) => (name: string, on: boolean) => void run({ act, name, on })
  const people = v.choices.people.map((name) => ({ name, color: null }))

  return <section aria-label="Manage" data-slot="pr-manage" className="flex flex-col gap-2">
    {spot && open && v.draft && v.can.edit && createPortal(<Button type="button" variant="outline" size="sm" data-slot="pr-ready" className={TAP} disabled={busy} onClick={() => void run({ act: "ready" })}>Ready for review</Button>, spot)}
    <div className={`flex flex-wrap items-center gap-2 text-xs ${TAPS}`}>
      {/* Up to date is the header's to say (onBranch); here only what Update branch or a conflict needs. */}
      {open && v.behind !== null && (!!v.behind || v.conflicts) && <span data-slot="pr-behind" className="text-muted-foreground">{!v.behind ? `Up to date with ${v.base}` : `${commits(v.behind)} behind ${v.base}`}{v.conflicts && (v.behind ? ". It has conflicts, so it can’t be updated here" : ". It has conflicts")}</span>}
      {open && !!v.behind && !v.conflicts && v.can.branch && <>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(update("MERGE"))}>Update branch…</Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(update("REBASE"))}>Update with rebase…</Button>
      </>}
      {open && <Button type="button" variant="outline" size="sm" aria-expanded={box === "chat"} onClick={() => toggle("chat")}>{chat ? "Continue…" : "Start a chat…"}</Button>}
      <Button type="button" variant="outline" size="sm" aria-expanded={box === "more"} onClick={() => toggle("more")}>Manage<ChevronDown aria-hidden="true" /></Button>
    </div>
    {ask && <section aria-label={ask.act === "close" ? "Confirm close" : "Confirm update"} className={cn("flex flex-col gap-2 rounded-lg border border-border p-3 text-sm", FLAT)}>
      {ask.act === "close" ? <p>Close #{ask.number} <span className="wrap-anywhere">{ask.title}</span> in <b>{ask.repo}</b> as <b>{ask.account}</b>, without merging it?</p>
        : <p>{ask.method === "REBASE" ? <>Rebase #{ask.number} onto <b>{ask.base}</b></> : <>Merge <b>{ask.base}</b> into #{ask.number}</>} in <b>{ask.repo}</b> as <b>{ask.account}</b>? It is {commits(ask.behind ?? 0)} behind.</p>}
      <p className="text-xs text-muted-foreground">{ask.act === "close" ? "Everyone who can see it sees it closed. You can reopen it while its branch exists."
        : `Its checks run again, and an approval covers only the earlier commit.${ask.method === "REBASE" ? " Its commits get new IDs, so any copy of the branch must be fetched again." : ""}`}</p>
      <div className={`flex gap-2 ${TAPS}`}>
        <Button type="button" size="sm" variant={ask.act === "close" ? "destructive" : "default"} disabled={busy} onClick={() => void run(ask.act === "close" ? { act: "close" } : update(ask.method!), ask)}>{busy ? "Asking GitHub…" : ask.act === "close" ? "Close it" : ask.method === "REBASE" ? "Rebase it" : "Update it"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAsk(null)}>Cancel</Button>
      </div>
    </section>}
    {box === "chat" && open && <section aria-label="Continue" className={cn("flex max-h-[50dvh] flex-col gap-2 overflow-y-auto rounded-lg border border-border p-3 text-sm", FLAT)}>
      {!chat ? <>
        <p>No chat was found for this pull request. A new one starts on its branch, in its own folder.</p>
        <div className={`flex gap-2 ${TAPS}`}><Button type="button" size="sm" disabled={!startChat} onClick={startChat}>{startChat ? "Start a chat" : "Making the folder…"}</Button></div>
      </> : <>
        <p className="flex flex-wrap items-center gap-x-1.5"><span>Goes to the chat</span>{goto(chat)}{chat.archived && <span className="text-muted-foreground">It is archived.</span>}</p>
        <Textarea aria-label="Message to its chat" rows={7} maxLength={20000} className="max-h-72 shrink-0" disabled={busy || chat.archived} value={text} onChange={(e) => setWords(e.target.value)} />
        <div className={`flex flex-wrap gap-2 ${TAPS}`}>
          {chat.archived ? <Button type="button" size="sm" disabled={busy} onClick={() => { setBusy(true); setError(""); void unarchive(chat.id).catch(() => ({ status: 0 })).then((r) => { setBusy(false); if (r.status !== 200) setError("The chat could not be unarchived."); setAttempt((n) => n + 1) }) }}>Unarchive</Button>
            : <Button type="button" size="sm" disabled={busy || !text.trim()} onClick={() => void run({ act: "continue", chat: chat.id, text })}>{busy ? "Sending…" : "Send"}</Button>}
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setBox(""); setWords(null) }}>Cancel</Button>
        </div>
      </>}
    </section>}
    {box === "more" && <section aria-label="Labels, people and state" className="flex flex-wrap items-center gap-2">
      {v.can.triage && <>
        <Many label="Labels" now={v.labels.map((l) => l.name)} all={v.choices.labels} off={busy} set={setIn("label")} />
        <Many label="Assigned to" now={v.assignees} all={people} off={busy} set={setIn("assignee")} />
        <Many label="Reviewers" now={v.reviewers} all={people.filter((p) => p.name !== v.author)} off={busy} set={setIn("reviewer")} />
      </>}
      {!!v.teams.length && <span className="text-xs text-muted-foreground">Also asked: {v.teams.join(", ")}</span>}
      {open && v.can.edit && !v.draft && <Button type="button" variant="outline" size="sm" className={TAP} disabled={busy} onClick={() => void run({ act: "draft" })}>Make it a draft</Button>}
      {open && v.can.close && <Button type="button" variant="outline" size="sm" className={TAP} disabled={busy} onClick={() => void run({ act: "close" })}>Close…</Button>}
      {v.state === "CLOSED" && v.can.reopen && <Button type="button" variant="outline" size="sm" className={TAP} disabled={busy} onClick={() => void run({ act: "reopen" })}>Reopen</Button>}
      {!Object.values(v.can).some(Boolean) && <p className="text-xs text-muted-foreground">{v.account} may not change this pull request.</p>}
    </section>}
    {said && <p role="status" data-slot="pr-managed" className="flex flex-wrap items-center gap-x-1.5 text-sm pointer-coarse:gap-2"><span>{said.words}</span>{said.chats.map(goto)}{said.after && <span className="text-muted-foreground">{said.after}</span>}</p>}
    {error && <p role="alert" data-slot="pr-manage-error" className="text-sm wrap-anywhere text-destructive">{error}</p>}
  </section>
}
