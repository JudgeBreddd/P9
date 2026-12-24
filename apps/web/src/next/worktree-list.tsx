// The Git card's worktree list: every folder git links to the chat's repository (git worktree list), with its branch,
// the chats working there, its PR and checks from GitHub, its changed files, and the card's own Commit, Push and Pull
// pointed at that folder (git-actions.mjs checks the folder against git's list). No delete: removing a folder an agent
// may still use is not offered here.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import GitActions, { gitCall, type GitAnswer, type GitStatus, type TreeChat, type Worktree } from "./git-actions"
import { CHECKS, onGithub, type Pull } from "./github-reference-dialog"

const ROW_ACTIONS = ["commit", "push", "pull"]
const tail = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder

export default function WorktreeList({ chatId, list, chats, openChat, github, reread, close }: {
  chatId: string; list: { here: string; worktrees: Worktree[] }; chats: TreeChat[]; openChat: (id: string) => void
  github: boolean; reread: () => void; close: () => void
}) {
  // The linked repository's open PRs, matched to a row by its branch.
  const [pulls, setPulls] = React.useState<Pull[]>([])
  React.useEffect(() => {
    if (!github) return
    const read = () => { void gitCall("githubPulls", { id: chatId }).then((r) => r?.status === 200 && setPulls(r.body.pulls)) }
    read()
    return onGithub(read)
  }, [chatId, github])
  const agents = new Set(list.worktrees.flatMap((w) => w.chats).filter((id) => chats.some((c) => c.id === id))).size
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="git-worktrees" className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Folders of this repository</DialogTitle>
          <DialogDescription>{list.worktrees.length} folders · {agents} agent{agents === 1 ? "" : "s"} in them</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col divide-y divide-border">
          {list.worktrees.map((w) => <Row key={w.folder} chatId={chatId} w={w} here={w.folder === list.here} chats={chats} openChat={openChat}
            viewPr={(n) => { close(); window.dispatchEvent(new CustomEvent("p9-github", { detail: n })) }} pr={w.branch ? pulls.find((p) => p.branch === w.branch) : undefined} reread={reread} />)}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

// Status reads run three at a time, so a list of many worktrees does not start a git status in each at once.
let reading = 0
const waiting: (() => void)[] = []
const slot = (): Promise<void> => (reading < 3 ? (reading++, Promise.resolve()) : new Promise((go) => waiting.push(go)))
const free = () => { const next = waiting.shift(); if (next) next(); else reading-- }

function Row({ chatId, w, here, chats, openChat, viewPr, pr, reread }: {
  chatId: string; w: Worktree; here: boolean; chats: TreeChat[]; openChat: (id: string) => void; viewPr: (n: number) => void; pr?: Pull; reread: () => void
}) {
  const live = !w.bare && !w.prunable
  // This folder's status, read through the chat with the folder named; read again after each action.
  const [st, setSt] = React.useState<GitStatus | null>(null)
  const [run, setRun] = React.useState<string | null>(null)
  const read = () => { if (live) void slot().then(() => gitCall("gitStatus", { id: chatId, folder: w.folder })).then((r) => r?.status === 200 && !r.body.error && setSt(r.body)).finally(free) }
  React.useEffect(read, [chatId, w.folder]) // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (a: object, label: string): Promise<GitAnswer> => {
    if (run) return null
    setRun(label)
    const r = await gitCall("gitAct", { id: chatId, act: { ...a, folder: w.folder } })
    setRun(null); read(); reread()
    return r ?? { status: 503, body: { error: "daemon-unavailable" } }
  }
  const [word, tone] = pr ? CHECKS[pr.checks ?? ""] ?? ["no checks", ""] : ["", ""]
  const mine = chats.filter((c) => w.chats.includes(c.id))
  return (
    <li data-worktree={w.folder} className="flex flex-col gap-1.5 py-2.5 first:pt-0">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <b className="font-medium" title={w.folder}>{tail(w.folder)}</b>
        <span className="font-mono text-xs text-link">{w.branch ?? (w.head ? `detached at ${w.head.slice(0, 7)}` : "no commit")}</span>
        {here && <span className="text-xs text-muted-foreground">project folder</span>}
        {w.prunable && <span className="text-xs text-destructive">gone from disk</span>}
        {w.bare && <span className="text-xs text-muted-foreground">bare</span>}
        {st && <span data-slot="tree-changed" className={cn("text-xs", st.files.length ? "text-foreground" : "text-muted-foreground")}>
          {st.files.length + (st.more ? +st.more : 0)} changed</span>}
        {pr && <span className="text-xs"><b className="font-medium text-link">#{pr.number}</b>{" "}<span className={tone || "text-muted-foreground"}>{word}</span></span>}
      </div>
      <p className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={w.folder}>{w.folder}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {mine.map((c) => (
          <Button key={c.id} type="button" variant="ghost" size="xs" data-tree-chat={c.id} onClick={() => openChat(c.id)} className="h-6 max-w-64 gap-1.5 px-1.5 text-xs">
            <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", c.state === "running" ? "bg-link" : "bg-muted-foreground/50")} />
            <span className="truncate">{c.title || "Untitled chat"}</span>
            {c.state === "running" && <span className="text-link">working</span>}
          </Button>
        ))}
        {pr && <Button type="button" variant="outline" size="xs" data-tree-pr={pr.number} className="h-6 px-2 text-xs"
          onClick={() => viewPr(pr.number)}>View PR</Button>}
      </div>
      {st && <GitActions chatId={`${chatId}\u0000${w.folder}`} st={st} run={run} pr={null} only={ROW_ACTIONS} act={act}
        write={(a) => gitCall("gitAct", { id: chatId, act: { ...a, folder: w.folder } })} wantPr={read}
        viewPr={async () => ({ why: "View PR is on the row." })} toComposer={() => {}} />}
    </li>
  )
}
