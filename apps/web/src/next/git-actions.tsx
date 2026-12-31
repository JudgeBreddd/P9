// Git actions on /next's Workspace card: the row's button (Commit, Push or Pull, as
// git-state.mjs quickAction picks), its menu with View PR and Open PR, the open PR's row (its checks and one action),
// the commit, push, Open PR and merge dialogs, and Write it in the commit and Open PR dialogs. NextApp loads it lazily, only for a live chat with a git status. The
// rules and words are git-state.mjs's, shared with the old card.
import * as React from "react"
import { ChevronDownIcon } from "lucide-react"
import { refStateWord, refTone } from "./github-ref-state.mjs"
import { RefSymbol } from "./github-refs-store"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { quickAction, menuItems, onDefault, prRow, prTask, failText, METHOD, GIT_WHY, gitSaid } from "../git-state.mjs"
import { WRITE_WHY } from "../write-why.mjs"
import { say } from "./say"
import { useCantKeep } from "./cant-keep"
import { cantKeep, openTab, shownChat } from "./phone-chat.mjs"
import { cn } from "@/lib/utils"
import { lazy } from "./lazy"

// The repository's worktrees, each with the open chats last shown in it (git-actions.mjs worktrees); the list is its own chunk.
export type Worktree = { folder: string; head: string | null; branch: string | null; bare: boolean; prunable: boolean; chats: string[] }
export type TreeChat = { id: string; title: string; state: string }
const WorktreeList = lazy(() => import("./worktree-list"))
const BranchSwitch = lazy(() => import("./branch-switch"))
// A call about the chat body.id names, to the machine that chat is on; null when none was answered.
export const gitCall = async (action: string, body: { id: string; [k: string]: unknown }): Promise<GitAnswer> => {
  const r = await shownChat.call?.(body.id, action, body)
  return r?.status ? r : null
}

export type GitFile = { path: string; from?: string; xy: string; filtered?: boolean }
export type GitStatus = { root: string; branch: string | null; head?: string | null; stamp?: unknown; isDefault?: boolean; files: GitFile[]; more?: number }
// A changed file's state in a word, as the commit dialog and the phone's Changes list say it.
export const fileState = (f: GitFile) => f.xy === "??" ? "new" : f.from ? "renamed" : f.xy.includes("D") ? "deleted" : f.filtered ? "maybe changed" : "changed"
export type GitAnswer = { status: number; body?: any } | null
type Act = { action: string; [k: string]: unknown }
type PushAsk = { act: Act; c: { ref: string; remote: string; label: string; isDefault: boolean | null; token: string } }
type MergeAsk = { act: Act; c: { number: number; title: string; base: string; repo: string; prHead: string; method: string; token: string } }
type PrAsk = { act: Act; c: { source: string; branch: string; base: string; baseBranch: string; isDefault?: boolean; subject: string; text: string; token: string } }
// The PR read as the daemon gave it (gitPr), or null while none is shown.
export type GitPr = { pr: { number: number; title: string; url: string; isDraft?: boolean; detail?: { headOid: string; base: string; state?: string; isDraft?: boolean; checks?: string | null; mergeable?: string | null; failing?: { name: string; url?: string }[] } } | null; [k: string]: unknown } | null

// What an action says while it is out.
const runOf = (a: Act) => a.action === "merge" ? (a.confirm ? "Merging…" : "Asking GitHub…") : a.action === "ready" ? "Marking ready…"
  : a.action === "open-pr" ? (a.confirm ? "Opening PR…" : "Asking GitHub…") : ({ commit: "Committing…", push: "Pushing…", pull: "Pulling…", "switch-main": "Switching…", "switch-branch": "Switching…" } as Record<string, string>)[a.action]
// What the Open PR dialog held, per chat, source repository and branch, until a PR is opened or found:
// a refused or failed one reopens with it, never on another branch's PR.
// typed: not the words it opened with. out: its call is not answered yet.
const prDrafts = new Map<string, { title: string; body: string; draft: boolean; typed: boolean; out: boolean }>()
const draftKey = (chatId: string, x: { source?: unknown; branch?: unknown }) => [chatId, x.source, x.branch].join("\0")
// What the commit dialog held, per chat, until a commit lands: a refused one reopens with it.
const drafts = new Map<string, { message: string; nb: string; off: string[]; out: boolean }>()
// Refused ones wait here with their dialog closed, and the window's restart would drop them.
const COMMIT_LEFT = "the commit message you are writing", PR_LEFT = "the pull request you are writing"
cantKeep.add(() => [[...drafts.values()].some((d) => !d.out && d.message.trim()) ? COMMIT_LEFT : null, [...prDrafts.values()].some((d) => !d.out && d.typed) ? PR_LEFT : null])

// NextApp keys it by chat; an answer's notice shows wherever the person is, as the old card's toasts do.
export default function GitActions({ chatId, st, run, pr, act, write, wantPr, viewPr, github, toComposer, ask, asked, only, trees, className }: {
  /** Where it is not under the card's branch row. */
  className?: string
  chatId: string; st: GitStatus; run: string | null; pr: GitPr
  /** A worktree row: only these actions; the rest show off, with the reason. */
  only?: string[]
  /** The chat's own card: its summary line of the repository's worktrees, and what a row needs to name and open a chat. */
  trees?: { chats: TreeChat[]; openChat: (id: string) => void }
  /** A Git row of the command list (Ctrl+K): the action to run here, as the menu would; asked() clears it once taken. */
  ask?: string | null; asked?: () => void
  act: (a: Act, label: string) => Promise<GitAnswer>
  /** Write it: the writer in Settings > Git drafts the text (kind and what it is about); the daemon's answer. */
  write: (a: Act) => Promise<GitAnswer>
  /** The menu opened: read the status and the PR again. */
  wantPr: () => void
  /** View PR: GitHub asked again; the link to open, or why nothing opens. */
  viewPr: () => Promise<{ url?: string; why?: string }>
  /** A linked project: View PR opens P9's PR view (github-reference-dialog.tsx) instead of the browser. */
  github?: boolean
  /** Fix and Resolve: the task goes into the chat's box, after what is typed there; the person sends it. */
  toComposer: (text: string) => void
}) {
  // An answer's words, as the old card's toasts say them (kind git); a finished one does not wait in the Notification Center.
  const tell = (a: { txt: string; level: string }, done = false) => say({ kind: "git", ...a }, done)
  const [committing, setCommitting] = React.useState(false)
  const [branching, setBranching] = React.useState(false)
  const [push, setPush] = React.useState<PushAsk | null>(null)
  const [merge, setMerge] = React.useState<MergeAsk | null>(null)
  const [opening, setOpening] = React.useState<PrAsk | null>(null)
  const send = async (a: Act) => {
    const r = await act(a, runOf(a))
    if (!r) return
    if (a.action === "push" && r.body?.error === "confirm-push") return setPush({ act: a, c: r.body })
    if ((a.action === "merge" || a.action === "ready") && r.body?.error === "confirm-merge") return setMerge({ act: a, c: r.body })
    if (a.action === "open-pr" && r.body?.error === "confirm-pr") return setOpening({ act: a, c: r.body })
    if (a.action === "commit" && r.status === 200) drafts.delete(chatId)
    if (a.action === "open-pr") {
      if (r.status !== 200) return tell({ txt: failText(r), level: "warn" })
      const p = r.body.pr
      prDrafts.delete(draftKey(chatId, r.body))
      return tell({ txt: r.body.reused ? `This branch already has pull request #${p.number}; View PR opens it.` : `Opened pull request #${p.number} on ${p.repo}${p.isDraft ? " as a draft" : ""}. View PR opens it.`, level: "ok" }, true)
    }
    if (a.action === "merge" || a.action === "ready")
      return r.status === 200 ? tell({ txt: r.body.merged ? `Merged pull request #${r.body.number} on ${r.body.repo}.` : `Pull request #${r.body.number} is ready for review.`, level: "ok" }, true) : tell({ txt: failText(r), level: "warn" })
    tell(gitSaid(a, r), r.status === 200)
  }
  const view = async () => {
    const failed = () => tell({ txt: "The pull request did not open.", level: "warn" }, true)
    const openLink = (window as any).p9?.openLink
    // A browser opens a tab only inside the tap, so it opens the address the card already has, asking nothing first.
    if (!openLink && !github) {
      const known = (menuItems(st, pr) as { action: string; url?: string }[]).find((i) => i.action === "view-pr")?.url
      if (known) { try { openTab(known) } catch { failed() } return }
    }
    const v = await viewPr()
    if (!v.url) return tell({ txt: v.why ?? "The pull request did not open.", level: "warn" })
    const number = /\/pull\/([1-9]\d*)$/.exec(v.url)?.[1]
    if (number && github) return void window.dispatchEvent(new CustomEvent("p9-github", { detail: Number(number) }))
    if (!openLink) return tell({ txt: "Found the pull request. Tap View PR again to open it.", level: "ok" }, true)
    Promise.resolve().then(() => openLink(v.url)).catch(failed)
  }
  const go = (action: string) => {
    if (run) return
    if (action === "commit") return setCommitting(true)
    if (action === "push") return void send({ action: "push", root: st.root, branch: st.branch, head: st.head })
    if (action === "pull") return void send({ action: "pull", root: st.root, branch: st.branch, head: st.head ?? null })
    if (action === "view-pr") return void view()
    if (action === "switch-main") return void send({ action, root: st.root })
    if (action === "branches") return setBranching(true)
    if (action === "pulls") return void window.dispatchEvent(new CustomEvent("p9-github", { detail: 0 }))
    if (action === "open-pr") void send({ action: "open-pr", root: st.root, branch: st.branch, head: st.head })
  }
  React.useEffect(() => { if (ask) { asked?.(); go(ask) } }, [ask]) // eslint-disable-line react-hooks/exhaustive-deps

  // The open PR's row: #N, its checks, and one action (git-state.mjs prRow). Fix and Resolve put a task in the chat's box.
  const row: { number: number; title: string; checks: string; act: { label: string; action: string | null; disabled: boolean; why: string; tip?: string } | null } | null = run ? null : prRow(st, pr)
  const prGo = (action: string) => {
    if (!row || !pr?.pr?.detail || run) return
    if (action === "pr-fix" || action === "pr-resolve") return toComposer(prTask(row, pr.pr.detail, action))
    const base = { root: st.root, branch: st.branch, number: row.number, prHead: pr.pr.detail.headOid }
    void send({ action: action === "pr-ready" ? "ready" : "merge", ...base })
  }
  const q: { label: string; action?: string; disabled?: boolean; why?: string } = run ? { label: run, disabled: true, why: "Running" } : quickAction(st)
  const items: { action: string; label: string; disabled: boolean; why: string }[] = menuItems(st, pr).filter((i: { action: string }) => !only || only.includes(i.action))
  if (only && q.action && !only.includes(q.action)) Object.assign(q, { disabled: true, why: "That runs from a chat in this folder." })
  // The summary line: read on mount and when the menu opens; shown once the repository has more than one worktree.
  const [list, setList] = React.useState<{ here: string; worktrees: Worktree[] } | null>(null)
  const [listing, setListing] = React.useState(false)
  const readTrees = () => { if (trees) void gitCall("gitWorktrees", { id: chatId }).then((r) => r?.status === 200 && setList(r.body)) }
  React.useEffect(readTrees, [chatId, !!trees]) // eslint-disable-line react-hooks/exhaustive-deps
  const agents = list ? new Set(list.worktrees.flatMap((w) => w.chats).filter((id) => trees?.chats.some((c) => c.id === id))).size : 0
  // A linked project: Switch branch (branch-switch.tsx says there what stops it), and its open PRs from GitHub, whatever is
  // checked out (github-reference-dialog.tsx).
  if (github) items.push({ action: "branches", label: "Switch branch…", disabled: false, why: "" }, { action: "pulls", label: "Pull requests", disabled: false, why: "" })
  return (
    <div data-slot="git-actions" className={cn("mt-1.5 flex flex-col gap-1 pl-5", className)}>
      {row && (() => {
        const d = pr?.pr?.detail
        const refItem = { kind: "pull", state: d?.state ?? "OPEN", draft: d?.isDraft ?? pr?.pr?.isDraft, checks: d?.checks ?? null, mergeable: d?.mergeable ?? null }
        const tone = refTone(refItem, false)
        return (
        <div data-slot="git-pr" className="flex min-w-0 items-center gap-1.5 text-xs">
          <RefSymbol item={refItem} />
          <b data-pr-tone={tone} aria-label={`#${row.number} (${refStateWord(refItem)})`} className="truncate font-medium tabular-nums" title={`#${row.number} ${row.title}`}>#{row.number}</b>
          <span data-slot="git-checks" className="min-w-0 flex-1 truncate text-muted-foreground">{row.checks}</span>
          {row.act && (
            <Button type="button" variant="outline" size="xs" data-slot="git-pr-go" disabled={row.act.disabled} title={row.act.disabled ? row.act.why : row.act.tip}
              onClick={() => row.act?.action && prGo(row.act.action)} className="h-6 px-2 text-xs">
              {row.act.label}
            </Button>
          )}
        </div>
        )
      })()}
      <div className="flex items-center">
        <Button type="button" variant="outline" size="xs" data-slot="git-go" disabled={!!q.disabled} title={q.disabled ? q.why : undefined}
          onClick={() => q.action && go(q.action)} className="h-7 rounded-l-lg rounded-r-none border-r-0 px-2.5 text-xs">
          {q.label}
        </Button>
        <DropdownMenu onOpenChange={(open) => { if (open) { wantPr(); readTrees() } }}>
          <DropdownMenuTrigger render={<Button type="button" variant="outline" size="xs" aria-label="More git actions" data-slot="git-menu" disabled={!!run} className="h-7 rounded-l-none rounded-r-lg px-1.5" />}>
            <ChevronDownIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent data-slot="git-menu-items" align="start" className="w-64">
            {items.map((i) => (
              <DropdownMenuItem key={i.action} data-git-item={i.action} disabled={i.disabled} onClick={() => go(i.action)} className="flex-col items-start gap-0">
                <span>{i.label}</span>
                {i.disabled && i.why && <small className="text-xs text-muted-foreground">{i.why}</small>}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {trees && list && list.worktrees.length > 1 && (
        <Button type="button" variant="ghost" size="xs" data-slot="git-trees" onClick={() => setListing(true)}
          className={cn("h-6 justify-start px-0 text-xs text-muted-foreground hover:text-foreground", listing && "text-foreground")}>
          {list.worktrees.length} folders · {agents} agent{agents === 1 ? "" : "s"} in them
        </Button>
      )}
      {trees && listing && list && (
        <React.Suspense fallback={null}>
          <WorktreeList chatId={chatId} list={list} chats={trees.chats} openChat={(id) => { setListing(false); trees.openChat(id) }} github={!!github}
            reread={readTrees} close={() => setListing(false)} />
        </React.Suspense>
      )}
      {branching && <React.Suspense fallback={null}><BranchSwitch chatId={chatId} send={send} close={() => setBranching(false)} /></React.Suspense>}
      <Dialog open={!!merge} onOpenChange={(open) => { if (!open) setMerge(null) }}>
        <DialogContent data-slot="git-merge-ask" showCloseButton={false} className="sm:max-w-md">
          {merge && (
            <form onSubmit={(e) => { e.preventDefault(); const m = merge; setMerge(null); void send({ ...m.act, confirm: m.c.token }) }} className="contents">
              <DialogTitle>{METHOD[merge.c.method as keyof typeof METHOD] ?? "Merge"} #{merge.c.number}?</DialogTitle>
              <DialogDescription>
                <b>{merge.c.title}</b> goes into <b>{merge.c.base}</b> on <b>{merge.c.repo}</b>, at commit <code>{merge.c.prHead.slice(0, 7)}</code>. GitHub refuses it if new commits landed since. GitHub's merge only: the repository's own merge scripts do not run.
              </DialogDescription>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setMerge(null)}>Cancel</Button>
                <Button type="submit" autoFocus>{METHOD[merge.c.method as keyof typeof METHOD] ?? "Merge"}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {opening && <PrDialog chatId={chatId} ask={opening} close={() => setOpening(null)} send={send} write={write} />}
      {committing && <CommitDialog chatId={chatId} st={st} close={() => setCommitting(false)} send={send} write={write} />}
      <Dialog open={!!push} onOpenChange={(open) => { if (!open) setPush(null) }}>
        <DialogContent data-slot="git-push-ask" showCloseButton={false} className="sm:max-w-md">
          {push && (
            <form onSubmit={(e) => { e.preventDefault(); const p = push; setPush(null); void send({ ...p.act, confirm: p.c.token }) }} className="contents">
              <DialogTitle>Push to {push.c.ref}?</DialogTitle>
              <DialogDescription>
                {push.c.isDefault ? <><b>{push.c.ref}</b> is the default branch of <b>{push.c.remote}</b>.</>
                  : push.c.isDefault === null ? <>P9 cannot tell whether <b>{push.c.ref}</b> is the default branch of <b>{push.c.remote}</b>.</>
                  : <>This sends <b>{push.c.ref}</b> to <b>{push.c.remote}</b>.</>} The push goes to <code title={push.c.label}>{push.c.label}</code>.
              </DialogDescription>
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setPush(null)}>Cancel</Button>
                <Button type="submit" autoFocus>Push to {push.c.ref}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

// The commit dialog: the files, all ticked (untick to leave one out), the message, an optional
// new branch, Commit and Cancel. On the default branch, or one P9 cannot tell is not it, it says so and the button names it.
function CommitDialog({ chatId, st: live, close, send, write }: { chatId: string; st: GitStatus; close: () => void; send: (a: Act) => Promise<void>; write: (a: Act) => Promise<GitAnswer> }) {
  // The status as the dialog opened: a read meanwhile (a turn's end) adds no file, and the head and stamp sent are the
  // ones the user saw, so the daemon refuses a commit whose branch or staging moved since.
  const [st] = React.useState(live)
  const was = drafts.get(chatId)
  const [off, setOff] = React.useState<string[]>(() => (was?.off ?? []).filter((p) => st.files.some((f) => f.path === p)))
  const [message, setMessage] = React.useState(was?.message ?? "")
  const [nb, setNb] = React.useState(was?.nb ?? "")
  const [err, setErr] = React.useState("")
  // Write it fills the message only while it is still empty: it never replaces what was typed meanwhile.
  const typed = React.useRef(message); typed.current = message
  useCantKeep(message.trim() ? COMMIT_LEFT : null)
  const writeIt = () => {
    const files = st.files.map((f) => f.path).filter((p) => !off.includes(p))
    if (!files.length) { setErr(GIT_WHY["no-files"]); return null }
    setErr("")
    return { act: { action: "write", kind: "commit", files }, fill: (w: any) => { if (!typed.current.trim()) setMessage(w.message) } }
  }
  const branch = st.branch ?? ""
  const label = nb.trim() ? "Commit on " + nb.trim() : onDefault(st) ? "Commit to " + branch : "Commit"
  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault()
    const files = st.files.map((f) => f.path).filter((p) => !off.includes(p)), n = nb.trim()
    const held = { message, nb: n, off, out: false }
    drafts.set(chatId, held)
    if (!files.length) return setErr(GIT_WHY["no-files"])
    if (!message.trim()) return setErr(GIT_WHY["bad-message"])
    held.out = true; close()
    void send({ action: "commit", root: st.root, branch: st.branch, head: st.head ?? null, stamp: st.stamp, message, files, ...(n ? { newBranch: n } : onDefault(st) ? { confirmDefault: true } : {}) }).finally(() => { held.out = false })
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="git-commit" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <form noValidate onSubmit={submit} className="contents">
          <DialogTitle>Commit</DialogTitle>
          <DialogDescription>
            On <b>{branch}</b>{st.isDefault ? ", the default branch" : onDefault(st) ? " (P9 cannot tell whether it is the default branch)" : ""}, in <code title={st.root}>{st.root}</code>. Repository hooks run.
          </DialogDescription>
          <fieldset className="flex max-h-56 flex-col gap-1 overflow-auto">
            <legend className="mb-1 text-xs text-muted-foreground">{st.files.length}{st.more ? "+" : ""} changed</legend>
            {st.files.map((f) => (
              <label key={f.path} className="flex items-center gap-2 text-sm">
                <Checkbox checked={!off.includes(f.path)} onCheckedChange={(v) => setOff((o) => (v ? o.filter((p) => p !== f.path) : [...o, f.path]))} />
                <code className="min-w-0 flex-1 truncate" title={f.from ? f.from + " → " + f.path : f.path}>{f.path}</code>
                <span className="text-xs text-muted-foreground" title={f.filtered ? "This file goes through a content filter, which P9 does not run when it reads; git may find it unchanged." : undefined}>
                  {fileState(f)}
                </span>
              </label>
            ))}
          </fieldset>
          <WriteIt write={write} start={writeIt} off={!!message.trim()} say={setErr} />
          <label className="flex flex-col gap-1 text-sm">Message
            <Textarea name="msg" rows={3} maxLength={10000} autoFocus placeholder="What this commit does" value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>New branch <span className="text-muted-foreground">(optional: commit there and switch to it; {branch} stays where it is)</span></span>
            <Input name="nb" maxLength={255} autoComplete="off" spellCheck={false} placeholder={"Leave empty to commit on " + branch} value={nb} onChange={(e) => setNb(e.target.value)} />
          </label>
          {err && <p role="alert" data-slot="git-commit-err" className="text-sm text-destructive">{err}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" data-slot="git-commit-ok">{label}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Open PR: where it goes (the source and base repositories and branches, as GitHub has them), with
// the title and description started from the commit. Draft is ticked: a PR opened from P9 asks for review only when the
// person says. What it held reopens a refused or failed one, for the same source repository and branch only.
function PrDialog({ chatId, ask, close, send, write }: { chatId: string; ask: PrAsk; close: () => void; send: (a: Act) => Promise<void>; write: (a: Act) => Promise<GitAnswer> }) {
  const { act, c } = ask, was = prDrafts.get(draftKey(chatId, c))
  const [title, setTitle] = React.useState(was?.title ?? c.subject)
  const [body, setBody] = React.useState(was?.body ?? c.text)
  const [draft, setDraft] = React.useState(was?.draft !== false)
  const [err, setErr] = React.useState("")
  // Write it fills the title and description only if neither changed since the press: typing meanwhile wins.
  const now = React.useRef({ title, body }); now.current = { title, body }
  useCantKeep(title !== c.subject || body !== c.text ? PR_LEFT : null)
  const writeIt = () => {
    const t0 = title, b0 = body
    setErr("")
    return { act: { action: "write", kind: "pr", base: c.base, baseBranch: c.baseBranch },
      fill: (w: any) => { if (now.current.title === t0 && now.current.body === b0) { setTitle(w.title); setBody(w.body) } } }
  }
  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault()
    // A commit's own text can pass the fields' limits (they hold only typing); said here, not as bad-pr.
    const no = !title.trim() ? "Write a title." : title.length > 256 ? `The title is ${title.length} characters; shorten it to 256.`
      : body.length > 60000 ? `The description is ${body.length} characters; shorten it to 60,000.` : ""
    if (no) return setErr(no)
    const pr = { title, body, draft }, held = { ...pr, typed: title !== c.subject || body !== c.text, out: true }
    prDrafts.set(draftKey(chatId, c), held); close()
    void send({ ...act, confirm: c.token, ...pr }).finally(() => { held.out = false })
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="git-open-pr" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <form noValidate onSubmit={submit} className="contents">
          <DialogTitle>Open a pull request</DialogTitle>
          <DialogDescription>
            From <b>{c.source}</b> <b>{c.branch}</b> into <b>{c.base}</b> <b>{c.baseBranch}</b>{c.isDefault ? <>. <b>{String(act.branch)}</b> is this repository's default branch.</> : "."}
          </DialogDescription>
          <WriteIt write={write} start={writeIt} say={setErr} />
          <label className="flex flex-col gap-1 text-sm">Title
            <Input name="title" maxLength={256} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">Description
            <Textarea name="body" rows={5} maxLength={60000} className="max-h-60" value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox name="draft" checked={draft} onCheckedChange={(v) => setDraft(!!v)} /> Open as a draft
          </label>
          {err && <p role="alert" data-slot="git-open-pr-err" className="text-sm text-destructive">{err}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" data-slot="git-open-pr-ok">Open pull request</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Write it (git-write.mjs writeInto): the daemon has the writer picked in Settings > Git draft the text; it only fills the
// fields. The button says Writing… until it answers; a refusal says why in the dialog (the old card's toast words).
function WriteIt({ write, start, off, say }: { write: (a: Act) => Promise<GitAnswer>; start: () => { act: Act; fill: (w: any) => void } | null; off?: boolean; say: (t: string) => void }) {
  const [writing, setWriting] = React.useState(false)
  const go = async () => {
    const w = start(); if (!w) return
    setWriting(true)
    const r = await write(w.act)
    setWriting(false)
    if (!r) return
    if (r.status === 200) return w.fill(r.body)
    say((WRITE_WHY as Record<string, string>)[r.body?.error] ?? failText(r))
  }
  return (
    <Button type="button" variant="outline" size="sm" data-slot="git-write" disabled={writing || off} onClick={() => void go()}
      title="An agent drafts it from the changes (Settings > Git)." className="self-start">
      {writing ? "Writing…" : "Write it"}
    </Button>
  )
}
