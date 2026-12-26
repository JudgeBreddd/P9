// Anymouse on /next: the old screen's idea / bug / gripe box. The desktop
// main process sends it; the daemon files it as an issue or main opens GitHub's prefilled page. Loaded when first
// opened, so startup carries only the top bar's button.
import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"

const p9 = () => (window as any).p9
const MAX = 50000 // the daemon's limit (anymouse.mjs MAX_NOTE); a longer note stays in the box, marked, and does not send
const en = (n: number) => n.toLocaleString("en-US")
const KINDS: [string, string][] = [["idea", "Idea"], ["bug", "Bug"], ["gripe", "Gripe"]]
// Kept while the page lives, so closing the box keeps the note. sent: the note GitHub got whole, which the next open
// clears (a cut note, and anything typed since it went, stay).
const kept = { text: "", sent: "", kind: "idea" }
cantKeep.add(() => (kept.text.trim() && kept.text !== kept.sent ? "the Anymouse note you are writing" : null))

export default function Anymouse({ open, close, page }: { open: boolean; close: () => void; page: string }) {
  const [text, setText] = React.useState(kept.text)
  const [kind, setKind] = React.useState(kept.kind)
  const [note, setNote] = React.useState("")
  const [web, setWeb] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const now = React.useRef(text) // the box as it is now, for a send that ends after more was typed
  const put = (t: string) => { now.current = kept.text = t; setText(t) }
  React.useEffect(() => {
    if (!open) return
    if (kept.text === kept.sent) put("")
    kept.sent = ""; setNote(""); setWeb(false)
  }, [open])
  const n = text.trim().length, over = n > MAX
  const send = async (browser: boolean) => {
    setBusy(true); setNote("")
    try {
      if (!p9()?.anymouse) throw new Error("Anymouse needs the desktop app")
      const sent = text
      const r = await p9().anymouse({ kind, text: sent.trim(), page, ...(browser ? { browser } : {}) })
      setWeb(r.body?.refused === true)
      if (r.status !== 200) throw new Error(r.body?.error ?? "couldn't send (" + r.status + ")")
      // Filed by the token: the box empties, unless the note changed while it went.
      if (!r.body.opened && now.current === sent) put("")
      setNote(r.body.opened ? "Opened GitHub in your browser: finish the issue there. Your note is still here to copy." + (r.body.cut ? " It was too long for a link, so GitHub got only the start" + (r.body.kept ? " (the first " + en(r.body.kept) + " of " + en(r.body.total) + " characters)" : "") + "; paste the rest from here." : "") : "Sent as issue #" + r.body.number + ". Thanks.")
      // GitHub got the whole note, so it clears on the next open; opened whole in the browser and unchanged, the box
      // closes. A cut note keeps the box open: the rest is pasted from it.
      if (!r.body.cut) kept.sent = sent
      if (r.body.opened && !r.body.cut && now.current === sent) close()
    } catch (err) { setNote((err as Error).message) }
    finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent data-slot="anymouse" className="sm:max-w-lg">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); send(false) }}>
          <DialogTitle>Anymouse</DialogTitle>
          <DialogDescription>An idea, a bug or a gripe. It becomes an issue on P9's GitHub. A bug also carries P9's doctor check, names and keys taken out.</DialogDescription>
          <div role="radiogroup" aria-label="Kind" className="grid grid-cols-3 gap-2">
            {KINDS.map(([k, label]) => (
              <Button key={k} type="button" role="radio" aria-checked={kind === k} variant={kind === k ? "default" : "outline"} onClick={() => { kept.kind = k; setKind(k) }}>{label}</Button>
            ))}
          </div>
          <Textarea aria-label="Your note" placeholder="What should we know?" rows={6} className="max-h-60" value={text} aria-invalid={over} onChange={(e) => put(e.currentTarget.value)} autoFocus />
          <p aria-live="polite" className={"text-xs " + (over ? "text-destructive" : "text-muted-foreground")}>
            {over ? en(n) + " / 50,000: " + en(n - MAX) + " too many. Your text is kept; shorten it to send." : en(n) + " / 50,000"}
          </p>
          {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Close</Button>
            {web && <Button type="button" variant="outline" disabled={busy} onClick={() => send(true)}>Open on GitHub</Button>}
            <Button type="submit" disabled={!n || over || busy}>Send</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
