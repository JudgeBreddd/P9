// Switch branch on the Git card: the linked checkout's branches, this machine's first and then the ones only GitHub has
// (git-switch.mjs). A press on one sends the switch; the server checks everything again. While something stops a switch
// the dialog says what, and the list shows with nothing to press. A branch open in another folder names that folder.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { failText, switchOff } from "../git-state.mjs"
import { gitCall } from "./git-actions"

type Branch = { name: string; remote?: boolean; folder?: string }
type Listed = { root: string; branch: string | null; head: string | null; branches: Branch[]; more: number; stale: boolean; off: { error: string } | null }
const SHOWN = 100

export default function BranchSwitch({ chatId, send, close }: {
  chatId: string; send: (a: { action: string; [k: string]: unknown }) => Promise<void>; close: () => void
}) {
  const [list, setList] = React.useState<Listed | null>(null)
  const [err, setErr] = React.useState("")
  const [find, setFind] = React.useState("")
  React.useEffect(() => {
    let on = true
    void gitCall("gitBranches", { id: chatId }).then((r) => {
      if (!on) return
      if (r?.status === 200) setList(r.body); else setErr(failText(r ?? { status: 503, body: { error: "daemon-unavailable" } }))
    })
    return () => { on = false }
  }, [chatId])
  const found = list?.branches.filter((b) => b.name.toLowerCase().includes(find.trim().toLowerCase())) ?? []
  const off = list ? switchOff(list.off) : ""
  const hidden = found.length - SHOWN
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="git-branches" className="max-h-[85dvh] grid-rows-[auto_auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader className="min-w-0">
          <DialogTitle>Switch branch</DialogTitle>
          <DialogDescription className="min-w-0 break-words">
            {list ? <>{list.branch ? <>On <b>{list.branch}</b></> : "On no branch"}, in <code>{list.root}</code>.</> : err ? "The branches could not be read." : "Reading the branches…"}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-2">
          {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
          {off && <p role="status" data-slot="git-switch-off" className="text-sm">{off}</p>}
          {list?.stale && <p className="text-xs text-muted-foreground">GitHub did not answer, so its branches are as last fetched.</p>}
          {list && <Input aria-label="Find a branch" placeholder="Find a branch" autoComplete="off" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />}
        </div>
        {list && (
          <ul className="flex min-h-0 min-w-0 flex-col gap-0.5 overflow-y-auto">
            {found.slice(0, SHOWN).map((b) => {
              const here = !b.remote && b.name === list.branch
              return (
                <li key={b.name}>
                  <Button type="button" variant="ghost" data-branch={b.name} disabled={here || !!b.folder || !!off}
                    onClick={() => { close(); void send({ action: "switch-branch", root: list.root, branch: list.branch, head: list.head, to: b.name }) }}
                    className="h-auto min-h-9 w-full flex-col items-stretch gap-0 px-2 py-1.5 text-left font-normal">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 flex-1 break-all whitespace-normal font-mono text-sm">{b.name}</span>
                      {(here || b.remote) && <span className="shrink-0 text-xs text-muted-foreground">{here ? "current" : "on GitHub"}</span>}
                    </span>
                    {b.folder && <span className="text-xs break-all whitespace-normal text-muted-foreground">Open in {b.folder}</span>}
                  </Button>
                </li>
              )
            })}
            {!found.length && <li className="px-2 py-1.5 text-sm text-muted-foreground">No branch matches.</li>}
            {(hidden > 0 || list.more > 0) && <li className="px-2 py-1.5 text-xs text-muted-foreground">
              {hidden > 0 ? `${hidden} more: type part of a name to find one.` : `${list.more} more branches are not listed.`}</li>}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
