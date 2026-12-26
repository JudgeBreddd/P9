// Fork under a reply: a new chat that holds this one up to and including that reply, opened when it is made. While it
// is being made, and after it could not be made or opened, its row stays shown (data-shown) so the result is seen with
// the pointer elsewhere. With from, it is the rest of the line where a fork begins instead: that the files are shared, and the
// way back to the chat it came from.
import * as React from "react"
import { GitForkIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

type Answer = { status?: number; body?: { conversation?: string; title?: string; error?: string; detail?: string } }
type Store = { fork?: (chat: string, at: number) => Promise<Answer>; selectChat: (id: string) => boolean; getState: () => { activeChatId: string | null } }

export default function MsgFork({ store, chat, at, from }: { store: unknown; chat?: string; at?: number; from?: { id: string; working: boolean; history?: boolean } }) {
  const s = store as Store
  const [said, setSaid] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [made, setMade] = React.useState("")
  if (from) return (<>
    {from.history && " The agent could not fork its own session here, so it gets the history above as text, shortened if it is long, not its full memory."}
    {" The files are not copied: both chats work in the same folder."}
    {from.working && " The original chat was working in this folder when this fork was made, so both may change the same files."}
    {said
      ? <span className="ms-2" data-slot="fork-origin-gone">{said}</span>
      : <Button type="button" variant="outline" size="xs" className="ms-2" data-slot="fork-origin" onClick={() => { if (!s.selectChat(from.id)) setSaid("That chat is gone.") }}>Open the original</Button>}
  </>)
  const go = async (button: HTMLElement) => {
    // The thread this button is in. It outlives a redraw of the replies (a full read of every chat gives them new
    // nodes, this button included) and leaves the page when its chat is closed, in the main view or in a split pane.
    const thread = button.closest('[data-slot="thread-scroll"]')
    setBusy(true); setSaid(""); setMade("")
    const r: Answer = await Promise.resolve(s.fork?.(chat as string, at as number)).catch((e) => ({ body: { detail: String(e?.message || e) } })) ?? {}
    const id = r.status === 201 && r.body?.conversation
    // The new chat reaches the list as the daemon's own event, a moment after the answer. Someone who opened another
    // chat meanwhile stays there.
    let open = false
    for (let i = 0; id && i < 50 && thread?.isConnected !== false && s.getState().activeChatId === chat && !(open = s.selectChat(id)); i++) await new Promise((done) => setTimeout(done, 100))
    setBusy(false)
    // Made but not shown here: say so, or the next press makes a second one.
    if (id && !open) setMade(`The fork was made. Look for "${r.body?.title ?? "Fork of this chat"}" in the chat list.`)
    if (!id) setSaid(r.body?.error === "fork-unavailable" ? "This reply cannot be forked now." : `Could not fork: ${String(r.body?.detail ?? r.body?.error ?? r.status ?? "no answer from P9").replace(/\.?$/, ".")}`)
  }
  return (<>
    <Button type="button" variant="ghost" size="icon-xs" data-slot="msg-fork" data-shown={busy || said || made ? "" : undefined} aria-label="Fork from this reply" title={said || "Fork: a new chat up to this reply"} disabled={busy} onClick={(e) => void go(e.currentTarget)}>
      {busy ? <Spinner className="size-3" /> : said ? <XIcon data-slot="fork-failed" className="text-destructive" /> : <GitForkIcon />}
    </Button>
    <span className={said ? "self-center text-xs text-destructive" : "self-center text-xs"} data-slot="fork-said" aria-live="polite">{said || made}</span>
  </>)
}
