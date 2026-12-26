// An issue's own managing in the view a #N opens (a chat on it, its words, labels, people, close and reopen), and the
// GitHub page's New issue box. The daemon decides everything again (issue-manage.mjs); this draws it and asks first
// before a close.
import { cantKeep } from "./phone-chat.mjs"
import * as React from "react"
import { cn } from "@/lib/utils"
import { FLAT } from "./view-frame"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { Many } from "./github-manage"
import { TAP, TAPS } from "./github-review"

type Label = { name: string; color: string | null }
type Choices = { labels: Label[]; people: string[] }
type Issue = {
  account: string; title: string; text: string; version: string; state: string; reason: string | null
  labels: Label[]; assignees: string[]; choices: Choices
  can: { edit: boolean; label: boolean; assign: boolean; close: boolean; reopen: boolean }
}
type Template = { name: string; title: string; text: string; labels: string[]; assignees: string[] }
type Fresh = { account: string; visibility: string; enabled: boolean; blank: boolean; triage: boolean; choices: Choices; templates: Template[]; forms: { file: string; name: string }[] }
type Confirm = { token: string; account: string; repo: string; number: number; title: string; reason: Reason }
type Reason = "COMPLETED" | "NOT_PLANNED"
export type IssueAnswer = { status?: number; body?: Partial<Omit<Issue, "reason">> & Partial<Omit<Fresh, "choices">> & Partial<Omit<Confirm, "reason">> & { reason?: string | null; error?: string; output?: string; already?: boolean; left?: string[] } }

const DONE: Record<string, string> = { COMPLETED: "done", NOT_PLANNED: "not planned", DUPLICATE: "a duplicate" }
const WHY: Record<string, string> = {
  "account-changed": "This machine is signed in to GitHub as someone else now, so nothing was sent. Check the name shown, then try again.",
  "visibility-changed": "Who can see the repository changed, so nothing was sent. Check the line above Create, then try again.",
  "issues-off": "This repository takes no new issues.",
  "title-needed": "It needs a title of one line, 256 characters at most.",
  "not-allowed": "This GitHub account may not do that here.",
  "not-offered": "The repository no longer offers one of those labels or people. The list is read again.",
  "not-assigned": "GitHub said yes but did not assign them: they may have no access to this repository.",
  "issue-changed": "It changed on GitHub since you began, so nothing was saved. The newest is shown below and yours is still in the box: Save again puts yours over it.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open it again.",
  "github-reference-unavailable": "GitHub could not find this, or the current login cannot read it.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "daemon-outdated": "The P9 on that machine is too old for this. Update it first.",
  "act-unknown": "GitHub did not say whether it was done. What it says now is shown here.",
  "post-unknown": "GitHub did not say whether it was made. Look at the list before you press Create again.",
  "newest-unknown": "GitHub did not list your newest issues, so P9 could not check that this one is not there already. Nothing was sent. Try again.",
  "outcome-unknown": "P9 did not say whether it was done. Look on GitHub before you try again.",
  busy: "Something else is still being done to this issue.",
}
const reason = (r: IssueAnswer) => { const e = r.body?.error ?? ""
  return e === "github-refused" ? `GitHub refused it: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}` : WHY[e] ?? (r.status ? `P9 could not do it (${e || r.status}).` : "P9 did not answer.") }
const tooOld = (r: IssueAnswer) => r.body?.error === "daemon-outdated" || (r.status === 404 && !r.body?.error)
const plain = (s: string) => s.replace(/\r\n?/g, "\n") // as a text box holds it
const people = (c: Choices) => c.people.map((name) => ({ name, color: null }))
const toggled = (list: string[], name: string, on: boolean) => on ? [...list, name] : list.filter((x) => x !== name)

// What is typed and not sent, by place (owner/name#1, or NEW). Kept outside the view, so closing it or a failed send
// neither loses it nor lets it go twice.
type Draft = { title: string; text: string; busy?: boolean; error?: string; was?: { title: string; text: string; version: string }; repo?: string; labels?: string[]; assignees?: string[] }
const NEW = "new", drafts = new Map<string, Draft>(), watchers = new Set<() => void>()
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f) } }
const put = (at: string, d: Draft | null) => { if (d) drafts.set(at, d); else drafts.delete(at); watchers.forEach((f) => f()) }
const patch = (at: string, part: Partial<Draft>) => { const d = drafts.get(at); if (d) put(at, { ...d, ...part }) }
// It is in this window's memory only, so an update names it first.
cantKeep.add(() => ([...drafts.values()].some((d) => (d.title.trim() || d.text.trim()) && !(d.was && d.was.title === d.title && d.was.text === d.text)) ? "the GitHub issue you are writing" : null))
const useDraft = (at: string) => React.useSyncExternalStore(watch, () => drafts.get(at))

function Fields({ at, d, focus }: { at: string; d: Draft; focus?: boolean }) {
  return <>
    <Input aria-label="Title" placeholder="Title" autoFocus={focus} maxLength={256} disabled={d.busy} value={d.title} onChange={(e) => patch(at, { title: e.target.value })} className="shrink-0 pointer-coarse:h-11" />
    <Textarea aria-label="Text" placeholder="What is it about? Markdown works." maxLength={65536} disabled={d.busy} value={d.text} onChange={(e) => patch(at, { text: e.target.value })} className="max-h-[40dvh] min-h-40 shrink-0" />
  </>
}

export function GithubIssue({ repo, number, call, stamp, refresh, startChat, link }: {
  repo: string; number: number
  /** No act: the read. */
  call: (act?: object) => Promise<IssueAnswer>
  /** Changes when the view reads GitHub again. */
  stamp: number
  refresh: () => void
  /** Opens a new chat with #N in its box; answers what went wrong. */
  startChat: () => Promise<string | null>
  /** Open on GitHub: the row's last button. */
  link: React.ReactNode
}) {
  const at = `${repo}#${number}`, d = useDraft(at)
  const [answer, setAnswer] = React.useState<IssueAnswer | null>(null)
  const [attempt, setAttempt] = React.useState(0)
  const [ask, setAsk] = React.useState<Confirm | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const callRef = React.useRef(call), up = React.useRef(true)
  const pressed = React.useRef(false) // Edit goes once pressed, so the cursor goes to the title; a kept edit takes none
  callRef.current = call
  React.useEffect(() => { up.current = true; return () => { up.current = false } }, [])
  React.useEffect(() => {
    let on = true
    void callRef.current().catch(() => ({}) as IssueAnswer).then((r) => { if (on) setAnswer((was) => r.status !== 200 && was?.status === 200 ? was : r) })
    return () => { on = false }
  }, [attempt, stamp])
  const v = answer?.status === 200 && answer.body?.can ? answer.body as Issue : null
  const start = <Button type="button" variant="outline" size="sm" data-slot="issue-chat" disabled={busy} onClick={() => { setBusy(true); setError(""); void startChat().catch(() => "P9 did not answer.").then((why) => { if (up.current) { setBusy(false); setError(why ?? "") } }) }}>Start a chat</Button>

  const run = async (act: { act: string; [more: string]: unknown }, confirm?: Confirm) => {
    setBusy(true); setError("")
    const r = await call({ ...act, repo, account: (confirm ?? v!).account, ...(confirm && { confirm: confirm.token }) }).catch(() => ({}) as IssueAnswer)
    if (!up.current) { if (r.status !== 200 && r.body?.error !== "confirm-issue") toast.add({ title: `#${number} was not changed`, description: reason(r), type: "error" }); return }
    setBusy(false)
    if (r.body?.error === "confirm-issue") { setAsk(r.body as Confirm); return }
    setAsk(null)
    if (r.status !== 200) setError(reason(r))
    if (["label", "assignee"].includes(act.act)) setAttempt((n) => n + 1); else refresh()
  }
  const save = async () => {
    const was = d!.was!, title = d!.title.trim()
    const sent = { ...(title !== was.title && { title }), ...(d!.text !== was.text && { text: d!.text }) }
    if (!Object.keys(sent).length) { put(at, null); return }
    patch(at, { busy: true, error: undefined })
    const r = await call({ act: "edit", repo, account: v!.account, version: was.version, ...sent }).catch(() => ({}) as IssueAnswer)
    if (r.status === 200) put(at, null)
    else {
      // Changed on GitHub since: the next Save is made from what it says now, which the view shows.
      const now = r.body?.error === "issue-changed" ? await call().catch(() => ({}) as IssueAnswer) : null
      // A field nobody touched takes the newest, so what the box shows is what the issue will say.
      const n = now?.status === 200 ? { title: now.body!.title!, text: plain(now.body!.text!), version: now.body!.version! } : null
      patch(at, { busy: false, error: reason(r), ...(n && { was: n, ...(!("title" in sent) && { title: n.title }), ...(!("text" in sent) && { text: n.text }) }) })
      if (!up.current) toast.add({ title: `#${number} was not saved`, description: reason(r), type: "error" })
    }
    if (up.current) refresh()
  }
  if (!v) return <div data-slot="issue-manage" className={`flex flex-wrap items-center gap-2 text-xs text-muted-foreground ${TAPS}`}>
    {start}
    {!answer ? <span role="status">Reading its labels and people…</span> : !tooOld(answer) && <><span role="alert">{reason(answer)}</span><Button type="button" variant="outline" size="xs" onClick={() => { setAnswer(null); setAttempt((n) => n + 1) }}>Retry</Button></>}
    {error && <span role="alert" className="text-destructive">{error}</span>}
    {link}
  </div>

  const open = v.state === "OPEN", can = v.can
  return <section aria-label="Manage" data-slot="issue-manage" className="flex flex-col gap-2">
    <div className={`flex flex-wrap items-center gap-2 ${TAPS}`}>
      {start}
      {can.edit && !d && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { const text = plain(v.text); pressed.current = true; put(at, { title: v.title, text, was: { title: v.title, text, version: v.version } }) }}>Edit</Button>}
      {can.label && <Many label="Labels" now={v.labels.map((l) => l.name)} all={v.choices.labels} off={busy} set={(name, on) => void run({ act: "label", name, on })} />}
      {can.assign && <Many label="Assigned to" now={v.assignees} all={people(v.choices)} off={busy} set={(name, on) => void run({ act: "assignee", name, on })} />}
      {open && can.close && <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" disabled={busy} />}>Close<ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuItem className="pointer-coarse:min-h-11" onClick={() => void run({ act: "close", reason: "COMPLETED" })}>As done…</DropdownMenuItem>
          <DropdownMenuItem className="pointer-coarse:min-h-11" onClick={() => void run({ act: "close", reason: "NOT_PLANNED" })}>As not planned…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>}
      {!open && can.reopen && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run({ act: "reopen" })}>Reopen</Button>}
      {!open && DONE[v.reason ?? ""] && <span className="text-xs text-muted-foreground">Closed as {DONE[v.reason!]}</span>}
      {!Object.values(can).some(Boolean) && <span className="text-xs text-muted-foreground">{v.account} may not change this issue.</span>}
      {link}
    </div>
    {ask && <section aria-label="Confirm close" className={cn("flex flex-col gap-2 rounded-lg border border-border p-3 text-sm", FLAT)}>
      <p>Close #{ask.number} <span className="wrap-anywhere">{ask.title}</span> in <b>{ask.repo}</b> as <b>{ask.account}</b>, marked {DONE[ask.reason]}?</p>
      <p className="text-xs text-muted-foreground">Everyone who can see it sees it closed. You can reopen it.</p>
      <div className={`flex gap-2 ${TAPS}`}>
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void run({ act: "close", reason: ask.reason }, ask)}>{busy ? "Asking GitHub…" : "Close it"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAsk(null)}>Cancel</Button>
      </div>
    </section>}
    {d && <section aria-label="Edit issue" className={cn("flex flex-col gap-2 rounded-lg border border-border p-3", FLAT)}>
      <Fields at={at} d={d} focus={pressed.current} />
      {d.error && <p role="alert" className="text-sm wrap-anywhere text-destructive">{d.error}</p>}
      <div className={`flex flex-wrap items-center gap-2 ${TAPS}`}>
        <Button type="button" size="sm" disabled={d.busy || !d.title.trim() || !can.edit} onClick={() => void save()}>{d.busy ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={d.busy} onClick={() => put(at, null)}>Cancel</Button>
        <span data-slot="posts-as" className="min-w-0 text-xs wrap-anywhere text-muted-foreground">Saves as <b className="font-medium text-foreground">{v.account}</b> on {repo}</span>
      </div>
    </section>}
    {error && <p role="alert" data-slot="issue-manage-error" className="text-sm wrap-anywhere text-destructive">{error}</p>}
  </section>
}

export function NewIssue({ repos, first, call, openLink, made, close }: {
  repos: string[]
  /** The repository the list shows. */
  first: string
  /** No act: what a new issue there needs. */
  call: (repo: string, act?: object) => Promise<IssueAnswer>
  openLink: (url: string) => void
  /** showing: the box is still open. */
  made: (repo: string, number: number, showing: boolean) => void
  close: () => void
}) {
  const kept = useDraft(NEW), d: Draft = kept ?? { title: "", text: "" }
  const repo = d.repo && repos.includes(d.repo) ? d.repo : first, labels = d.labels ?? [], assignees = d.assignees ?? []
  const [answer, setAnswer] = React.useState<(IssueAnswer & { repo: string }) | null>(null)
  const [attempt, setAttempt] = React.useState(0)
  const callRef = React.useRef(call), up = React.useRef(true)
  callRef.current = call
  // Whenever there is none, not only at first: one on its way that lands while the box is open again takes its draft along.
  React.useEffect(() => { if (!kept) put(NEW, { title: "", text: "", repo: first }) }, [kept, first])
  React.useEffect(() => { up.current = true
    return () => { up.current = false; const k = drafts.get(NEW); if (k && !k.busy && !k.title && !k.text) put(NEW, null) } }, [])
  React.useEffect(() => {
    let on = true
    void callRef.current(repo).catch(() => ({}) as IssueAnswer).then((r) => { if (on) setAnswer({ ...r, repo }) })
    return () => { on = false }
  }, [repo, attempt])
  const v = answer?.repo === repo && answer.status === 200 && answer.body?.choices ? answer.body as unknown as Fresh : null
  const failed = answer?.repo === repo && !v ? answer : null
  const offered = (list: string[], all: string[]) => list.filter((x) => all.includes(x))
  const mine = v ? { labels: offered(labels, v.choices.labels.map((l) => l.name)), assignees: offered(assignees, v.choices.people) } : { labels, assignees }

  // What is typed stays: a template goes under it.
  const use = (t: Template) => patch(NEW, { title: d.title.trim() ? d.title : t.title, text: d.text.trim() ? `${d.text}\n\n${plain(t.text)}` : plain(t.text),
    ...(v!.triage && { labels: [...new Set([...mine.labels, ...offered(t.labels, v!.choices.labels.map((l) => l.name))])], assignees: [...new Set([...mine.assignees, ...offered(t.assignees, v!.choices.people)])] }) })
  const send = async () => {
    patch(NEW, { busy: true, error: undefined })
    const r = await call(repo, { act: "create", repo, account: v!.account, visibility: v!.visibility, title: d.title.trim(), text: d.text, ...mine }).catch(() => ({}) as IssueAnswer)
    if (r.status === 200 && r.body?.number) {
      put(NEW, null)
      const n = r.body.number, left = r.body.left?.length ? `GitHub left out: ${r.body.left.join(", ")}.` : ""
      toast.add({ title: r.body.already ? `#${n} was there already, so no second one was made` : `Made #${n}`, ...(left && { description: left }) })
      made(repo, n, up.current)
      return
    }
    patch(NEW, { busy: false, error: reason(r) })
    if (up.current) setAttempt((n) => n + 1); else toast.add({ title: "The new issue was not made", description: `${reason(r)} Your text is kept in New issue.`, type: "error" })
  }
  const open = v?.visibility === "PUBLIC"
  return <Dialog open onOpenChange={(on) => { if (!on) close() }}>
    <DialogContent data-slot="new-issue" data-github-pane="page" className="flex max-h-dvh flex-col gap-3 overflow-y-auto max-sm:h-dvh max-sm:max-w-none max-sm:content-start max-sm:rounded-none sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>New issue</DialogTitle>
        <DialogDescription render={<div />} className={`flex flex-wrap items-center gap-2 ${TAPS}`}>
          {repos.length < 2 ? <span className="wrap-anywhere">{repo}</span> : <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" disabled={d.busy} className="max-w-full min-w-0 text-foreground" />}><span className="sr-only">Repository: </span><span className="truncate">{repo}</span><ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 max-w-80 min-w-44 overflow-y-auto">
              <DropdownMenuRadioGroup value={repo} onValueChange={(r) => patch(NEW, { repo: r as string, error: undefined })}>
                {repos.map((r) => <DropdownMenuRadioItem key={r} value={r} closeOnClick className="pointer-coarse:min-h-11"><span className="truncate">{r}</span></DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>}
          {!!v?.templates.length && <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" disabled={d.busy} className="text-foreground" />}>Template<ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 max-w-80 min-w-44 overflow-y-auto">
              {v.templates.map((t, i) => <DropdownMenuItem key={i} className="pointer-coarse:min-h-11" onClick={() => use(t)}><span className="truncate">{t.name || "Untitled"}</span></DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>}
        </DialogDescription>
      </DialogHeader>
      {v?.blank === false && <p data-slot="issue-no-blank" className="text-xs text-muted-foreground">This repository asks for a template or a form.</p>}
      {!!v?.forms.length && <p data-slot="issue-forms" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">Its forms open on GitHub:
        {v.forms.map((f) => <Button key={f.file} type="button" variant="link" size="xs" className={`max-w-full min-w-0 shrink px-0 ${TAP}`} onClick={() => openLink(`https://github.com/${repo}/issues/new?template=${encodeURIComponent(f.file)}`)}><span className="truncate">{f.name}</span></Button>)}</p>}
      <Fields at={NEW} d={d} />
      {v?.triage && <div className={`flex flex-wrap gap-2 ${TAPS}`}>
        <Many label="Labels" now={mine.labels} all={v.choices.labels} off={!!d.busy} set={(name, on) => patch(NEW, { labels: toggled(mine.labels, name, on) })} />
        <Many label="Assigned to" now={mine.assignees} all={people(v.choices)} off={!!d.busy} set={(name, on) => patch(NEW, { assignees: toggled(mine.assignees, name, on) })} />
      </div>}
      {v ? <p data-slot="posts-as" className="text-xs wrap-anywhere text-muted-foreground">{v.enabled ? <>Posts as <b className="font-medium text-foreground">{v.account}</b> on {repo}, which is <b className="font-medium text-foreground">{open ? "public" : v.visibility.toLowerCase()}</b>: {open ? "anyone can read it." : "only people with access can read it."}</> : WHY["issues-off"]}</p>
        : failed ? <div className="flex flex-wrap items-center gap-2 text-sm"><p role="alert">{tooOld(failed) ? WHY["daemon-outdated"] : reason(failed)}</p><Button type="button" variant="outline" size="xs" className={TAP} onClick={() => { setAnswer(null); setAttempt((n) => n + 1) }}>Retry</Button></div>
        : <p role="status" className="text-xs text-muted-foreground">Reading the repository…</p>}
      {d.error && <p role="alert" data-slot="new-issue-error" className="text-sm wrap-anywhere text-destructive">{d.error}</p>}
      <div className={`flex gap-2 ${TAPS}`}>
        <Button type="button" size="sm" disabled={d.busy || !v?.enabled || !d.title.trim()} onClick={() => void send()}>{d.busy ? "Creating…" : "Create issue"}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={d.busy} onClick={() => { put(NEW, null); close() }}>Discard</Button>
      </div>
    </DialogContent>
  </Dialog>
}
