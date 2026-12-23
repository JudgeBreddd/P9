// The phone's Changes view, opened from its Files tab: the open chat's changed files, each one's diff since the last
// commit, and the git actions of its Workspace card (Commit, then Push) at the foot. Reading only: every write is one of
// those actions. NextApp's Files page loads it on the first open.
import * as React from "react"
import { ChevronLeftIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { GIT_WHY } from "../git-state.mjs"
import { EDITOR_FRAME } from "./files"
import { fileState, gitCall, type GitFile, type GitStatus } from "./git-actions"
import { FileDiff, filesOf } from "./github-reference-dialog"

export type ChangesOf = {
  chatId: string; title: string
  /** null while git has not answered. */
  st: GitStatus | null
  actions: React.ReactNode
  /** Read the status and the branch's PR again. */
  refresh: () => void
}

// The pull request dialogs open over this view but are not inside it, so their Escape reaches it too.
const PR_OPEN = '[data-slot="github-reference"], [data-slot="github-pulls"]'

export default function Changes({ chatId, title, st: live, actions: now, refresh, onClose }: ChangesOf & { onClose: () => void }) {
  // A status read that failed leaves the last one up, with its actions: a commit being written is not lost to it, and the
  // daemon refuses one the folder has moved past.
  const last = React.useRef({ st: live, actions: now })
  if (live) last.current = { st: live, actions: now }
  const { st, actions } = last.current
  const [path, setPath] = React.useState<string | null>(null)
  const list = React.useRef<HTMLUListElement>(null)
  // A file that is committed or put back while it is open is no change any more: back to the list.
  // A file taken out of git but kept on disk is listed as deleted and as new; its diff is the new one, so that row stays.
  const files = [...new Map(st?.files.map((f) => [f.path, f])).values()]
  const file = files.find((f) => f.path === path)
  const back = () => {
    // The row takes the focus before the Back button goes: the dialog takes back a focus that was lost.
    if (list.current) list.current.hidden = false
    list.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path ?? "")}"]`)?.focus()
    setPath(null)
  }
  return (
    <Dialog open onOpenChange={(open, why) => { if (open || (why.reason === "escape-key" && document.querySelector(PR_OPEN))) return; if (file && why.reason === "escape-key") back(); else onClose() }}>
      <DialogContent data-slot="changes" className={EDITOR_FRAME}>
        <div className="flex min-w-0 items-center gap-1 py-1 pr-10 pl-2">
          {file && <Button type="button" variant="ghost" size="icon-sm" aria-label="Back to the changed files" autoFocus onClick={back}><ChevronLeftIcon /></Button>}
          <DialogTitle className={file ? "min-w-0 truncate font-mono text-sm" : "py-1 text-sm"}>{file ? file.path : "Changes"}</DialogTitle>
          <DialogDescription className="min-w-0 flex-1 truncate text-right text-xs">{file ? fileState(file) : [st?.branch, title].filter(Boolean).join(" · ")}</DialogDescription>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-y border-border bg-background">
          {/* Hidden, not gone, while a diff is open: Back finds it scrolled where it was. */}
          <ul ref={list} hidden={!!file} className="min-h-0 flex-1 overflow-y-auto">
            {files.map((f) => {
              const cut = f.path.replace(/\/$/, "").lastIndexOf("/") + 1
              return (
                <li key={f.path} className="border-b border-border/50">
                  <Button type="button" variant="ghost" data-path={f.path} onClick={() => setPath(f.path)} className="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-left font-normal">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-sm">{f.path.slice(cut)}</span>
                      {(f.from || cut > 0) && <span className="block truncate font-mono text-xs text-muted-foreground">{f.from ? "from " + f.from : f.path.slice(0, cut - 1)}</span>}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{fileState(f)}</span>
                  </Button>
                </li>
              )
            })}
            {!!st?.more && <li className="px-3 py-2 text-xs text-muted-foreground">and {st.more} more</li>}
            {st && !files.length && <li className="px-3 py-6 text-center text-xs text-muted-foreground">Nothing has changed since the last commit.</li>}
          </ul>
          {file && <OneFile key={file.path} chatId={chatId} file={file} st={st} gone={refresh} />}
        </div>
        <div className="flex items-center px-2 py-1.5">{actions}</div>
      </DialogContent>
    </Dialog>
  )
}

// One file's diff, read again whenever the status is; the last one stays up meanwhile. gone: the file is no change any
// more, so the status is read again and the view goes back to the list without it.
function OneFile({ chatId, file, st, gone }: { chatId: string; file: GitFile; st: GitStatus | null; gone: () => void }) {
  const [got, setGot] = React.useState<{ diff: string; truncated: boolean } | null>(null)
  const [failed, setFailed] = React.useState("")
  const [tries, setTries] = React.useState(0)
  React.useEffect(() => {
    let on = true
    void gitCall("gitDiff", { id: chatId, file: file.path }).then((r) => {
      if (!on) return
      if (r?.status === 200) { setGot(r.body); setFailed(""); return }
      if (r?.body?.error === "file-not-changed") gone()
      setFailed(!r ? "P9 did not answer." : (GIT_WHY as Record<string, string>)[r.body?.error] ?? "Git could not read this file's changes.")
    })
    return () => { on = false }
  }, [chatId, file.path, st, tries])
  const files = React.useMemo(() => filesOf(got?.diff ?? "").filter((f) => f.rows.length), [got?.diff])
  const none = file.path.endsWith("/") ? "This folder is a git repository of its own, so its changes are not shown here."
    : /^Binary files /m.test(got?.diff ?? "") ? "This is not a text file, so there are no lines to show."
    : file.filtered ? "No lines changed. The file goes through a content filter, which P9 does not run."
    : file.from ? "Renamed from " + file.from + ", with no other change." : "No lines changed."
  return (
    <div data-slot="changes-diff" tabIndex={0} aria-label={"Changes in " + file.path} role="region" className="min-h-0 flex-1 overflow-y-auto outline-none">
      {failed && <div role="alert" className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs"><span className="min-w-0 flex-1">{failed}</span>
        <Button type="button" variant="outline" size="xs" onClick={() => setTries((n) => n + 1)}>Retry</Button></div>}
      {got ? <>
        {files.map((f, i) => <FileDiff key={i} file={f} bare={files.length === 1} />)}
        {!files.length && <p className="px-3 py-6 text-center text-xs text-muted-foreground">{none}</p>}
        {got.truncated && <p className="px-3 py-2 text-xs text-muted-foreground">The rest of this change is too long to show here.</p>}
      </> : !failed && <p className="px-3 py-6 text-center text-xs text-muted-foreground">Loading…</p>}
    </div>
  )
}
