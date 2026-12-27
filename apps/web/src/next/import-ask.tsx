// The one question about the chats from before P9: once per P9, after its setup wizard is closed. It looks first and stays
// away with nothing to bring in. Yes and Not now both end it; Settings > General (settings-import.tsx) has the same button.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { broughtText, FAILED, foundText, STOPPED } from "./import-words.mjs"
import { ownCall } from "./phone-chat.mjs"
import { say } from "./say"
import { setupStore } from "./setup-open"

export type Found = { chats: number; from: string[]; projects: number }
export type Import = { asked: boolean; running: "find" | "bring" | "remove" | null; found: Found | null; imported: number; outside: { folder: string; chats: number }[]
  ended: { do: string; error?: string; failed?: number; chats?: number; kept?: number; projects?: number } | null; last: { chats: number; failed: number; left: Record<string, number> } | null }
const ask = (body = {}): Promise<Import | null> => ownCall("importChats", body).then((r: any) => (r?.status === 200 || r?.status === 202 ? r.body : null), () => null)
// Reads until nothing runs; null when P9 stops answering.
export async function settle(gone: () => boolean, seen?: (now: Import) => void) {
  for (let missed = 0; !gone();) {
    const now = await ask()
    if (now) { missed = 0; seen?.(now); if (!now.running) return now } else if (++missed > 10) return null
    await new Promise((r) => setTimeout(r, 700))
  }
  return null
}

export default function ImportAsk() {
  const setup = React.useSyncExternalStore(setupStore.subscribe, setupStore.isOpen)
  const [found, setFound] = React.useState<Found | null>(null)
  const box = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    let off = false
    void (async () => {
      const now = await ask()
      if (off || now?.asked !== false) return
      if (!now.found && !now.running) await ask({ do: "find" })
      const end = now.found ? now : await settle(() => off)
      if (!off && end && !end.asked && end.found?.chats) setFound(end.found)
    })()
    return () => { off = true }
  }, [])
  const later = () => { setFound(null); void ask({ do: "later" }) }
  const bring = async () => {
    setFound(null)
    const tell = (txt: string, level?: string) => say({ kind: "Earlier chats", txt, level })
    for (let tries = 0; tries < 5; tries++) {
      await ask({ do: "bring" }) // refused as busy: another window's import or look runs; it is waited for, and a look asks again
      const end = await settle(() => false), did = end?.ended
      if (!end) return tell(STOPPED, "warn")
      if (did?.do === "bring") return did.error ? tell(FAILED, "warn") : tell(broughtText(did), did.failed ? "warn" : "ok")
      await new Promise((r) => setTimeout(r, 700))
    }
    tell(FAILED, "warn")
  }
  if (!found || setup) return null
  return (
    // The first focus is the box, not a button: a key typed as it comes up presses nothing.
    <Dialog open onOpenChange={(open) => { if (!open) later() }} disablePointerDismissal>
      <DialogContent data-slot="import-ask" ref={box} initialFocus={box} showCloseButton={false} className="sm:max-w-md">
        <DialogTitle>Bring in your earlier chats?</DialogTitle>
        <DialogDescription>{foundText(found)}</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={later}>Not now</Button>
          <Button onClick={bring}>Bring them in</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
