// Fork under a reply: a new chat that holds this one up to and including that reply, opened when it is made. A fork
// that could not be made shows a cross that says why. ForkOrigin is the button on a fork's first line: back to the
// chat it came from, or the word that it is gone.
import * as React from "react"
import { GitForkIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"

type Store = { fork?: (chat: string, at: number) => Promise<string | null>; selectChat: (id: string) => boolean }

export default function MsgFork({ store, chat, at }: { store: unknown; chat: string; at?: number }) {
  const [said, setSaid] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const go = async () => {
    setBusy(true); setSaid("")
    const why = await (store as Store).fork?.(chat, at as number).catch((e) => `Could not fork: ${e?.message || e}`)
    setBusy(false); setSaid(why ?? "")
  }
  return (<>
    <Button type="button" variant="ghost" size="icon-xs" data-slot="msg-fork" aria-label="Fork from this reply" title={said || "Fork: a new chat up to this reply"} disabled={busy} onClick={() => void go()}>
      {said ? <XIcon data-slot="fork-failed" className="text-destructive" /> : <GitForkIcon />}
    </Button>
    <span className="sr-only" aria-live="polite">{said}</span>
  </>)
}

export function ForkOrigin({ store, id }: { store: unknown; id: string }) {
  const [gone, setGone] = React.useState(false)
  if (gone) return <span className="ms-2" data-slot="fork-origin-gone">That chat is gone.</span>
  return <Button type="button" variant="outline" size="xs" className="ms-2" data-slot="fork-origin" onClick={() => setGone(!(store as Store).selectChat(id))}>Open the original</Button>
}
