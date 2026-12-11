// The project page's Folder sprints (the old screen's Sprint window list, mission-sprint.mjs) and one copy's review (the old
// screen's sprint-copy-view.mjs). A folder sprint is a sprint from a folder with no remote: its work lives in P9's copy until
// the user says yes. Applied: the three lists, partial marked partial, a reason for each path. Not applied: the change to
// show, and the user's yes for exactly that change (its digest, checked again by the daemon); No closes without writing
// anything. The words are sprint-view-rules.mjs's, shared with the old screen. The list is every copy on this computer,
// as the old one is, and is left off the page when there are none. Desktop only, as the daemon serves these routes to the desktop alone; project-page.tsx loads it lazily.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { COPY_SHOWN, COPY_STALE, copiesFailed, copyChanges, copyFolder, copyRefusal, copyState } from "../sprint-view-rules.mjs"

type Answer = { status?: number; body?: any }
type Copy = { id: string; source: string; applied: boolean }
// A call that throws answers like a refusal, so every caller has one shape to read.
const mission = (action: string, body: object = {}): Promise<Answer> =>
  Promise.resolve().then(() => (window as any).p9.mission(action, body)).catch((e: Error) => ({ status: 0, body: { error: e?.message || String(e) } }))
const WHERE = "this computer"

const heading = (text: string) => <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{text}</h3>
const none = <p className="text-xs text-muted-foreground">None.</p>
const files = (title: string, items: string[]) => <>{heading(title)}{items.length
  ? <ul className="flex flex-col gap-0.5 text-xs">{items.map((p, k) => <li key={k}><code className="font-mono break-all">{p}</code></li>)}</ul> : none}</>
const reasons = (title: string, items: { path: string; reason: string }[]) => <>{heading(title)}{items.length
  ? <ul className="flex flex-col gap-0.5 text-xs">{items.map((i, k) => <li key={k} className="break-all"><code className="font-mono">{i.path}</code>: {i.reason}</li>)}</ul> : none}</>

type Shown = { kind: "loading" } | { kind: "done"; v: any } | { kind: "cannot"; why: string } | { kind: "ask"; p: any }

function Review({ copy, onClose }: { copy: Copy; onClose: () => void }) {
  const [shown, setShown] = React.useState<Shown>({ kind: "loading" })
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState("")
  const n = React.useRef(0)
  // Its record once applied, else the change to show; only the newest read draws, and none after the window closed.
  const show = React.useCallback(async () => {
    const mine = ++n.current
    const [view, pre] = await Promise.all([mission("sprintClose", { id: copy.id }), mission("sprintPreview", { id: copy.id })])
    if (mine !== n.current) return
    if (view.status === 200) setShown({ kind: "done", v: view.body })
    else if (pre.status !== 200) setShown({ kind: "cannot", why: copyRefusal(pre.body) })
    else setShown({ kind: "ask", p: pre.body })
  }, [copy.id])
  React.useEffect(() => { void show(); return () => { n.current++ } }, [show])

  // The yes: exactly the change shown (its digest); a refusal is said, and the change stays shown.
  const yes = async (p: any) => {
    if (busy) return
    setBusy(true); setSaid("")
    const r = await mission("sprintApply", { id: copy.id, shown: p.shown })
    if (r.status === 200) await show()
    else setSaid("Not applied: " + copyRefusal(r.body))
    setBusy(false)
  }
  const ask = shown.kind === "ask" ? shown.p : null, changes: string[] = ask ? copyChanges(ask) : []

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent data-slot="folder-sprint-review" className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogTitle>Folder sprint</DialogTitle>
        <DialogDescription className="break-all">{copy.source || copy.id}</DialogDescription>
        <div className="flex min-w-0 flex-col gap-2 text-sm">
          {shown.kind === "loading" ? <p role="status" className="text-xs text-muted-foreground">Loading…</p>
            : shown.kind === "cannot" ? <p role="status">Cannot show this copy: {shown.why}.</p>
            : shown.kind === "done" ? <>
              {/* The sentences come from the server, derived from the three lists; a pending apply shows no lists (they are unknown). */}
              {(shown.v.lines ?? []).map((l: string, k: number) => <p key={k} role="status" className="text-xs">{l}</p>)}
              {!shown.v.pending && <>{files("Written", shown.v.written)}{files("Rolled back", shown.v.rolledBack)}{reasons("Left or failed", shown.v.left)}</>}
            </> : <>
              <p data-slot="copy-ask">{COPY_SHOWN}</p>
              {changes.length ? <ul data-slot="copy-changes" className="flex flex-col gap-0.5 text-xs">{changes.map((c, k) => <li key={k}><code className="font-mono break-all">{c}</code></li>)}</ul> : none}
              {reasons("Not copied from your folder", ask.left ?? [])}
              <p className="text-xs text-muted-foreground">{COPY_STALE}</p>
              {said && <p role="status" data-slot="copy-said" className="text-xs text-destructive">{said}</p>}
            </>}
        </div>
        {ask && changes.length > 0 && (
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>No</Button>
            <Button type="button" disabled={busy} onClick={() => void yes(ask)}>{busy ? "Saving…" : "Yes"}</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

export default function FolderSprints() {
  const [r, setR] = React.useState<Answer | null>(null)
  const [open, setOpen] = React.useState<Copy | null>(null)
  const [tries, setTries] = React.useState(0)
  // Read on show, and again when a review closes (its yes may have applied one).
  React.useEffect(() => {
    let live = true
    void mission("sprintCopies").then((a) => { if (live) setR(a) })
    return () => { live = false }
  }, [tries])
  const copies: Copy[] | null = r?.status === 200 && Array.isArray(r.body?.copies) ? r.body.copies : null
  // Nothing on the page until the first answer, and nothing when this computer has no copies: most projects never have
  // one, so their pages carry no empty section. A list that does not read still says so.
  if (!r || (copies && !copies.length && !open)) return null

  return (
    <section aria-labelledby="pj-copies" data-slot="folder-sprints" className="flex flex-col gap-1">
      <h2 id="pj-copies" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        Folder sprints {!!copies?.length && <span className="ml-1 font-normal">{copies.length}</span>}
      </h2>
      {!copies ? <p role="status" data-slot="folder-sprints-said" className="px-2 text-sm">{copiesFailed(WHERE, r)}</p>
        : copies.map((c) => (
          <Button key={c.id} type="button" variant="ghost" data-slot="folder-sprint" data-applied={c.applied} title={(c.source || c.id) + (c.applied ? ": what was written to it" : ": the change waiting for your yes")}
            className="h-auto justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => setOpen(c)}>
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{copyFolder(c)}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{copyState(c)}</span>
          </Button>
        ))}
      {open && <Review copy={open} onClose={() => { setOpen(null); setTries((t) => t + 1) }} />}
    </section>
  )
}
