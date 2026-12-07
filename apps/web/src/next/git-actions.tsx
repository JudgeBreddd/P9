// Git actions on /next's Workspace card (the old screen's git-card.mjs): the row's button (Commit, Push or Pull, as
// git-state.mjs quickAction picks), its menu, the commit dialog and the push confirmation. NextApp loads it lazily, only
// for a live chat with a git status. The rules and words are git-state.mjs's, shared with the old card.
// ponytail: no PR row, View PR, Open PR or Write it yet; the old card has them.
import * as React from "react"
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { quickAction, menuItems, onDefault, GIT_WHY, gitSaid } from "../git-state.mjs"

type GitFile = { path: string; from?: string; xy: string; filtered?: boolean }
export type GitStatus = { root: string; branch: string | null; head?: string | null; stamp?: unknown; isDefault?: boolean; files: GitFile[]; more?: boolean }
export type GitAnswer = { status: number; body?: any } | null
type Act = { action: string; [k: string]: unknown }
type PushAsk = { act: Act; c: { ref: string; remote: string; label: string; isDefault: boolean | null; token: string } }

const RUN: Record<string, string> = { commit: "Committing…", push: "Pushing…", pull: "Pulling…" }
// What the commit dialog held, per chat, until a commit lands (git-card.mjs drafts): a refused one reopens with it.
const drafts = new Map<string, { message: string; nb: string; off: string[] }>()

// NextApp keys it by chat, so an answer that lands after a switch to another chat is not shown on that chat's card.
export default function GitActions({ chatId, st, run, act }: { chatId: string; st: GitStatus; run: string | null; act: (a: Act, label: string) => Promise<GitAnswer> }) {
  // ponytail: an answer's words show in a line under the row, as /next has no notices yet.
  const [said, setSaid] = React.useState<{ txt: string; level: string } | null>(null)
  const [committing, setCommitting] = React.useState(false)
  const [push, setPush] = React.useState<PushAsk | null>(null)
  const send = async (a: Act) => {
    setSaid(null)
    const r = await act(a, RUN[a.action])
    if (!r) return
    if (a.action === "push" && r.body?.error === "confirm-push") return setPush({ act: a, c: r.body })
    if (a.action === "commit" && r.status === 200) drafts.delete(chatId)
    setSaid(gitSaid(a, r))
  }
  const go = (action: string) => {
    if (run) return
    if (action === "commit") return setCommitting(true)
    if (action === "push") return void send({ action: "push", root: st.root, branch: st.branch, head: st.head })
    if (action === "pull") void send({ action: "pull", root: st.root, branch: st.branch, head: st.head ?? null })
  }
  const q: { label: string; action?: string; disabled?: boolean; why?: string } = run ? { label: run, disabled: true, why: "Running" } : quickAction(st)
  const items: { action: string; label: string; disabled: boolean; why: string }[] = menuItems(st, null).filter((i: { action: string }) => i.action in RUN)
  return (
    <div data-slot="git-actions" className="mt-1.5 flex flex-col gap-1 pl-5">
      <div className="flex items-center">
        <Button type="button" variant="outline" size="xs" data-slot="git-go" disabled={!!q.disabled} title={q.disabled ? q.why : undefined}
          onClick={() => q.action && go(q.action)} className="h-7 rounded-l-lg rounded-r-none border-r-0 px-2.5 text-xs">
          {q.label}
        </Button>
        <DropdownMenu>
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
      {said && <p data-slot="git-said" data-level={said.level} role="status" className={"text-xs " + (said.level === "ok" ? "text-muted-foreground" : "text-destructive")}>{said.txt}</p>}
      {committing && <CommitDialog chatId={chatId} st={st} close={() => setCommitting(false)} send={send} />}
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

// The commit dialog (git-card.mjs commitDialog): the files, all ticked (untick to leave one out), the message, an optional
// new branch, Commit and Cancel. On the default branch, or one P9 cannot tell is not it, it says so and the button names it.
function CommitDialog({ chatId, st: live, close, send }: { chatId: string; st: GitStatus; close: () => void; send: (a: Act) => Promise<void> }) {
  // The status as the dialog opened: a read meanwhile (a turn's end) adds no file, and the head and stamp sent are the
  // ones the user saw, so the daemon refuses a commit whose branch or staging moved since.
  const [st] = React.useState(live)
  const was = drafts.get(chatId)
  const [off, setOff] = React.useState<string[]>(() => (was?.off ?? []).filter((p) => st.files.some((f) => f.path === p)))
  const [message, setMessage] = React.useState(was?.message ?? "")
  const [nb, setNb] = React.useState(was?.nb ?? "")
  const [err, setErr] = React.useState("")
  const branch = st.branch ?? ""
  const label = nb.trim() ? "Commit on " + nb.trim() : onDefault(st) ? "Commit to " + branch : "Commit"
  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault()
    const files = st.files.map((f) => f.path).filter((p) => !off.includes(p)), n = nb.trim()
    drafts.set(chatId, { message, nb: n, off })
    if (!files.length) return setErr(GIT_WHY["no-files"])
    if (!message.trim()) return setErr(GIT_WHY["bad-message"])
    close()
    void send({ action: "commit", root: st.root, branch: st.branch, head: st.head ?? null, stamp: st.stamp, message, files, ...(n ? { newBranch: n } : onDefault(st) ? { confirmDefault: true } : {}) })
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="git-commit" showCloseButton={false} className="sm:max-w-lg">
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
                  {f.xy === "??" ? "new" : f.from ? "renamed" : f.xy.includes("D") ? "deleted" : f.filtered ? "maybe changed" : "changed"}
                </span>
              </label>
            ))}
          </fieldset>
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
