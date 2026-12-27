// Send to server from this page (carry.mjs carries it): the dialog that asks where a chat goes, and the strip above the box of
// a chat on its way: its progress and Cancel here, or Continue and Keep it here on any page once nothing carries it. Loaded on first use.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { carry, carrying, keepHere } from "./carry.mjs"
import { wideFolderWarning } from "../../../desktop/dev-folder.mjs"

type Call = (action: string, body: object) => Promise<{ status: number; body: any }>
type Machine = { id: string; name: string; status: string }
type Machines = { list: () => Machine[]; get: (id: string) => Machine | null; primary: () => Machine; transportOf: (id: string) => Call | null }
type Store = { machines?: Machines }
export type CarryChat = { id: string; title: string; machineId?: string }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const QUIET = 15_000 // nothing heard of the move for this long: nothing is carrying it
const size = (n: number) => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB"
const isPhone = () => !!document.querySelector('meta[name="p9-remote"]')
const useLive = (id: string) => React.useSyncExternalStore(carrying.subscribe, () => carrying.get(id))
const homeOf = (m: Machines, chat: CarryChat) => chat.machineId ?? m.primary().id
type Destination = { folder: string; wide: boolean; wideKind?: string | null; machine: string }
type Decision = boolean | "pick-folder"
type ApproveFolder = (folder: Destination, signal?: AbortSignal) => Promise<Decision>
const send = (m: Machines, chat: CarryChat, target: { id: string; name: string }, confirmFolder: ApproveFolder) => {
  const from = m.transportOf(homeOf(m, chat)), to = m.transportOf(target.id)
  return from && to ? carrying.run(chat.id, target.name, (o) => carry({ from, to, id: chat.id, target, confirmFolder, ...o })) : null
}

function useDestinationReview() {
  const [ask, setAsk] = React.useState<(Destination & { done: (answer: Decision) => void }) | null>(null)
  const pending = React.useRef<((answer: Decision) => void) | undefined>(undefined)
  React.useEffect(() => () => pending.current?.(false), [])
  const review: ApproveFolder = (destination, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve(false)
    const cancel = () => done(false)
    const done = (yes: Decision) => {
      signal?.removeEventListener("abort", cancel)
      pending.current = undefined
      setAsk(null)
      resolve(yes)
    }
    pending.current = done
    signal?.addEventListener("abort", cancel, { once: true })
    setAsk({ ...destination, done })
  })
  const warning = ask?.wide && wideFolderWarning(ask.folder, ask.machine, ask.wideKind, true)
  return { review, prompt: ask && <Dialog open onOpenChange={(open) => { if (!open) ask.done(false) }}>
    <DialogContent data-slot="move-folder-review" showCloseButton={false} className={warning ? "sm:max-w-lg border-2! border-destructive" : undefined}>
      <DialogTitle className={warning ? "wrap-anywhere text-destructive" : "wrap-anywhere"}>{warning ? warning.title : `Open ${ask.folder} on ${ask.machine}?`}</DialogTitle>
      <DialogDescription className="whitespace-pre-line">{warning ? [warning.body, warning.volume, warning.risk].filter(Boolean).join("\n\n") : "This folder is outside the destination workspace."}</DialogDescription>
      <DialogFooter>
        <Button type="button" autoFocus variant="outline" onClick={() => ask.done(false)}>Cancel</Button>
        {warning && <Button type="button" variant="outline" onClick={() => ask.done("pick-folder")}>Choose a folder instead</Button>}
        <Button type="button" variant={warning ? "destructive" : "default"} className="h-auto min-h-8 whitespace-normal wrap-anywhere" onClick={() => ask.done(true)}>{warning ? warning.open : "Use this folder"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog> }
}

export function CarryDialog({ store, chat, onClose }: { store: Store; chat: CarryChat; onClose: (sent: boolean) => void }) {
  const m = store.machines!, home = homeOf(m, chat)
  const targets = m.list().filter((x) => x.id !== home && x.status === "connected" && UUID.test(x.id))
  const [pick, setPick] = React.useState(targets[0]?.id)
  const [info, setInfo] = React.useState<{ bytes?: number; no?: string } | null>(null)
  const [said, setSaid] = React.useState<string | null>(null)
  const folder = useDestinationReview()
  const live = useLive(chat.id), target = targets.find((x) => x.id === pick)
  const busy = !!live?.going, open = React.useRef(true)
  React.useEffect(() => { open.current = true; return () => { open.current = false } }, [])
  React.useEffect(() => {
    let on = true
    void Promise.resolve(m.transportOf(home)?.("moveState", { id: chat.id })).catch(() => null).then((r) => {
      if (on) setInfo(r?.status === 200 ? r.body : { no: r?.status === 404 ? "Update P9 on the machine this chat is on, then try again." : "The machine this chat is on did not answer." })
    })
    return () => { on = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id])
  // Once the chat is paused the strip above its box carries on from here.
  React.useEffect(() => { if (busy && !["checking", "stopping"].includes(live!.phase)) onClose(true) }, [busy, live?.phase]) // eslint-disable-line react-hooks/exhaustive-deps
  // Cancel works while the machines are still being asked too: one that never answers does not hold the dialog.
  const leave = () => { if (busy) carrying.cancel(chat.id); onClose(false) }
  const go = async () => {
    setSaid(null)
    const out = await send(m, chat, target!, folder.review)
    if (!open.current) return // it went on in the strip; the user may be in another chat by now
    if (!out || out.refused || out.kept) setSaid(out?.message ?? "Could not reach both machines.")
    else onClose(true)
  }
  const note = said ?? info?.no
  if (folder.prompt) return folder.prompt
  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave() }}>
      <DialogContent data-slot="carry-dialog">
        <DialogTitle>Send this chat to another machine?</DialogTitle>
        <DialogDescription>
          "{chat.title}" stops here and carries on there. {info?.bytes ? `About ${size(info.bytes)} goes` : "It goes"} through this {isPhone() ? "phone" : "window"}: keep P9 open{isPhone() ? " and the screen on" : ""} until it finishes.
        </DialogDescription>
        <div role="group" aria-label="Send to" className="flex flex-col gap-1.5">
          {targets.map((x) => (
            <Button key={x.id} type="button" variant={x.id === pick ? "secondary" : "outline"} aria-pressed={x.id === pick} disabled={busy} className="justify-start" onClick={() => setPick(x.id)}>
              <span className="truncate">{x.name}</span>
            </Button>
          ))}
          {!targets.length && <p className="text-sm text-muted-foreground">No other machine is connected. Link one under Settings, Your machines.</p>}
        </div>
        <p className="text-sm text-muted-foreground">Files are not copied. The other machine must already have the files this chat changed; P9 checks before it sends anything.</p>
        {note && <p role="alert" className="text-sm text-destructive">{note}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={leave}>Cancel</Button>
          <Button type="button" data-slot="carry-send" disabled={busy || !target || !info || !!info.no} onClick={() => void go()}>{busy ? "Checking…" : "Send"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const WHAT: Record<string, string> = { checking: "Checking both machines…", stopping: "Pausing the chat…", syncing: "Waiting for the files to arrive there…", landing: "Setting it up there…" }

export function CarryStrip({ store, chat }: { store: Store; chat: CarryChat }) {
  const m = store.machines, live = useLive(chat.id), going = !!live?.going
  const folder = useDestinationReview()
  const from = m?.transportOf(homeOf(m, chat)) ?? null
  const [at, setAt] = React.useState<{ move: string; to: { machineId: string; name: string } | null; heard: number | null } | null>(null)
  React.useEffect(() => {
    if (going || !from) return
    let on = true
    const look = () => void from("moveState", { id: chat.id }).catch(() => null).then((r) => { if (on && r?.status === 200) setAt(r.body.state === "moving" ? { ...r.body, heard: r.body.quiet === null ? null : Date.now() - r.body.quiet } : null) })
    look()
    const t = setInterval(look, 5000)
    return () => { on = false; clearInterval(t) }
  }, [chat.id, going, from])
  const box = "flex flex-wrap items-center gap-2 rounded-xl border border-border bg-panel/95 px-3 py-2 text-sm"
  if (folder.prompt) return folder.prompt
  if (going) return (
    <div data-slot="carry-strip" role="status" className={box}>
      <div className="min-w-0 flex-1 basis-48">
        <p>{live!.phase === "sending" ? `Sending to ${live!.name}: ${size(live!.sent)} of ${size(live!.total)}` : WHAT[live!.phase]}</p>
        <p className="text-muted-foreground">Keep P9 open{isPhone() ? " and the screen on" : ""}.</p>
        <progress className="mt-1 h-1 w-full accent-foreground" max={live!.total || 1} value={live!.sent} aria-label="Sent" />
      </div>
      <Button type="button" variant="outline" size="sm" disabled={live!.stop.signal.aborted} onClick={() => carrying.cancel(chat.id)}>{live!.stop.signal.aborted ? "Cancelling…" : "Cancel"}</Button>
    </div>
  )
  // to null: the desktop's own move over SSH; its Send to remote button finishes that one.
  if (!m || !from || !at?.to) return null
  const name = at.to.name, to = m.get(at.to.machineId)?.status === "connected" ? m.transportOf(at.to.machineId) : null
  // This page's own move just stopped (live.message): its buttons show at once, unless another page was heard of since.
  const own = !!live?.message && (at.heard ?? 0) < (live.ended ?? 0) + 2000
  if (at.heard !== null && Date.now() - at.heard < QUIET && !own) return <div data-slot="carry-strip" role="status" className={box}>Another page is sending this chat to {name}.</div>
  return (
    <div data-slot="carry-strip" role="status" className={box}>
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-medium">Move paused</p>
        <p className="text-muted-foreground">{(own && live?.message) || `This chat was on its way to ${name}.`}{to ? "" : ` ${name} is not connected here: both buttons need it.`}</p>
      </div>
      <Button type="button" size="sm" disabled={!to} onClick={() => void send(m, chat, { id: at.to!.machineId, name }, folder.review)}>Continue</Button>
      <Button type="button" variant="outline" size="sm" disabled={!to} onClick={() => void carrying.run(chat.id, name, () => keepHere({ from, to: to!, id: chat.id, move: at.move, name }))}>Keep it here</Button>
    </div>
  )
}
