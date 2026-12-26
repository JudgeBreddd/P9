// The question of an update started on another machine (apps/desktop/fleet-ask.mjs): this window counts down a minute, then
// keeps what is not saved and says yes. What cannot be kept stops the count and is named; only the user goes on from there.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { keepUnsaved } from "./phone-chat.mjs"

export type Question = { id: string; version: string; until: number; /** the press it is about */ at?: number }

// What Update anyway gave up, for that press: its question can come once more, after the running turns, and is not asked again.
let given: { at?: number; what: string[] } = { what: [] }

export default function UpdateAsk({ q, done }: { q: Question; done: () => void }) {
  const [left, setLeft] = React.useState(() => Math.ceil((q.until - Date.now()) / 1000))
  const [unsaved, setUnsaved] = React.useState<string[] | null>(null)
  // One with no time left asks nothing (the press on this machine was the yes): it shows only what cannot be kept.
  const [quiet] = React.useState(left <= 0)
  const going = React.useRef(false)
  const answer = (what: "now" | "later") => { going.current = true; void (window as any).p9.updateAnswer(q.id, what).then(done, done) }
  const go = async () => {
    if (going.current) return
    going.current = true
    const rest = (await keepUnsaved()).filter((what) => given.at !== q.at || !given.what.includes(what))
    if (rest.length) { going.current = false; setUnsaved(rest) } else answer("now")
  }
  const goRef = React.useRef(go); goRef.current = go
  React.useEffect(() => {
    if (unsaved) return
    const tick = () => { const n = Math.ceil((q.until - Date.now()) / 1000); setLeft(n); if (n <= 0) void goRef.current() }
    tick()
    const t = setInterval(tick, 500)
    return () => clearInterval(t)
  }, [q.until, unsaved])
  if (quiet && !unsaved) return null
  return (
    <Dialog open onOpenChange={(open) => { if (!open) answer("later") }}>
      <DialogContent data-slot="update-ask" showCloseButton={false} className="sm:max-w-md">
        <DialogTitle>{unsaved ? "Save this before P9 updates" : `P9 updates to ${q.version} in ${Math.max(0, left)} s`}</DialogTitle>
        <DialogDescription render={<div />} className="text-sm">
          {unsaved ? <>
            <p>P9 cannot keep this through the update, so it waits:</p>
            <ul className="my-2 list-disc space-y-1 pl-5 text-foreground">{unsaved.map((what) => <li key={what}>{what}</li>)}</ul>
            <p>Later asks again in an hour. Update anyway loses it, and more of the same typed before the restart.</p>
          </> : <p>You started this update on another machine. Running chats finish their turn first. Unsent messages and unsaved file edits are kept. Later asks again in an hour.</p>}
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => answer("later")}>Later</Button>
          {unsaved ? <><Button variant="outline" className="text-destructive" onClick={() => { given = { at: q.at, what: unsaved }; answer("now") }}>Update anyway</Button>
            <Button onClick={go}>Check again</Button></>
            : <Button onClick={go}>Update now</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
