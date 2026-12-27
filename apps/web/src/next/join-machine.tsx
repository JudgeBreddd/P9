// Add a machine once, linked everywhere (apps/server/add-machine.mjs, link-group.mjs): the button on the new machine and its
// code, the card that approves it, what is still joining, the pairs that are not linked, and taking a machine off all of them.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Row } from "./settings"
import { StepCard } from "./private-address"
import { ownCall } from "./phone-chat.mjs"

export type Member = { id: string; name: string; online?: boolean; old?: boolean }
export type Ask = { id: string; name: string; code: string; expires: number; machineId?: string; origin?: string | null; state?: string; members?: Member[]; /** the linked machine that was asked, when not this one, and the machines it is linked with */ on?: string; linked?: Member[] }
export type Group = {
  me: Member; members: Member[]; asks: Ask[]; gaps: [Member, Member][]
  joining: { a: string; b: string; names: [string | null, string | null]; why: "linking" | "offline" | "old" | "no-address"; late: string[] }[]
}
type Chat = (action: string, body?: unknown) => Promise<{ status: number; body?: any } | null>
export const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
const and = (names: string[]) => (names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1))
const send = (chat: Chat, body: unknown) => Promise.resolve(chat("machineLink", body)).catch(() => null)

// Whom an approval links the new machine with: the one that was asked, the rest of the group, and the new one's own machines.
export function joinsOf(ask: Ask, group: Group) {
  const asked = ask.on ? group.members.find((m) => m.id === ask.on) ?? { id: ask.on, name: "the machine it asked" } : group.me
  // Asked elsewhere: that machine's own list, since it links the new one with no other. What is online is what this one knows.
  const theirs = (ask.linked ?? []).map((m) => group.members.find((mine) => mine.id === m.id) ?? m)
  const rest = (ask.on ? [{ ...group.me, online: true }, ...theirs] : group.members).filter((m) => m.id !== asked.id && m.id !== ask.machineId)
  const known = new Set([asked.id, ...rest.map((m) => m.id)])
  return { asked, rest, brings: (ask.members ?? []).filter((m) => !known.has(m.id)) }
}

// titled: the notice's window says who asks and the code above the card.
export function JoinCard({ ask, group, chat, can = true, titled, done }: { ask: Ask; group: Group; chat: Chat; can?: boolean; titled?: boolean; done: () => void }) {
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState("")
  const { asked, rest, brings } = joinsOf(ask, group), more = rest.length + brings.length > 0
  const answer = async (body: object, what: string) => {
    setBusy(true); setNote("")
    const r = await send(chat, body)
    setBusy(false)
    if (r?.status !== 200) setNote(r?.body?.error === "group-full" ? "That is more machines than P9 links together. Link it with one machine only, or remove one first."
      : `Could not ${what} ${ask.name}. If its request expired or was answered on another machine, this goes away by itself.`)
    done()
  }
  return (
    <div data-slot="join-card" className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
      {!titled && <p><strong>{ask.name} wants to join your machines.</strong> Code <strong className="font-mono">{ask.code}</strong></p>}
      {ask.state === "approved" ? <p className="text-xs text-muted-foreground">Approved. Waiting for {ask.name} to finish, until {at(ask.expires)}.</p> : <>
        <div className="text-xs">
          <p>It will be linked with:</p>
          <ul className="list-disc pl-5">
            {[{ ...asked, online: true }, ...rest].map((m) => <li key={m.id}>{m.name}{m.online === false && " (offline, joins when it is back)"}</li>)}
          </ul>
          {brings.length > 0 && <p className="pt-1">It is linked with {and(brings.map((m) => m.name))} already, so {brings.length === 1 ? "that one joins" : "those join"} too.</p>}
        </div>
        <p className="text-xs text-muted-foreground">Approve only if {ask.name} shows this code. Asks until {at(ask.expires)}.{ask.origin && ` It says it is at ${ask.origin}.`}</p>
      </>}
      {can && <div className="flex flex-wrap gap-2">
        {ask.state !== "approved" && <Button size="sm" disabled={busy} aria-label={"Approve machine " + ask.name}
          onClick={() => void answer({ approve: ask.id, ...(more ? { with: [...rest, ...brings].map((m) => m.id) } : {}) }, "approve")}>Approve</Button>}
        <Button size="sm" variant="outline" disabled={busy} aria-label={"Refuse machine " + ask.name} onClick={() => void answer({ refuse: ask.id }, "refuse")}>Refuse</Button>
        {ask.state !== "approved" && more && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer({ approve: ask.id }, "approve")}>Only link with {asked.name}</Button>}
      </div>}
      {note && <p role="alert" className="text-xs text-destructive">{note}</p>}
    </div>
  )
}

type Add = { phase: string; on?: string; id?: string; code?: string; others?: { name: string; address: string }[]; error?: string; link?: string; command?: string; names?: string[] }
const GOING = ["address", "looking", "asking", "waiting"]
const failed = ({ error, on = "that machine", names = [] }: Add) => ({
  "address-slow": "This machine's private address is on but does not answer yet. Tailscale can take a few minutes to make its first certificate. Try again in a few minutes.",
  "none-found": names.length ? `P9 did not answer on ${and(names)}. Open P9 there, turn on Private https address in Settings, Remote Connect, then try again.`
    : "None of your other computers is online in Tailscale. Turn one on that runs P9, then try again.",
  "all-linked": "This machine is linked with all of your other computers already.",
  refused: `The request was refused on ${on}, or on a machine linked with it.`,
  "removed-meanwhile": `A machine was removed while the request to ${on} waited, so nothing was linked. Try again for a new one.`,
  expired: "Nobody approved the code in time. Try again for a new one.",
  "too-many-pending": `Too many link requests are waiting on ${on}. Answer them there, or try again in 10 minutes.`,
  "rate-limited": `${on} has had too many link requests. Try again in 5 minutes.`,
  "login-required": `P9 on ${on} is too old to link. Update P9 there, then try again.`,
  "address-failed": "P9 could not turn on this machine's private address. Check that Tailscale is running, then try again.",
} as Record<string, string>)[error ?? ""] ?? `P9 could not ask ${on}. Check that P9 and Tailscale are running on both machines, then try again.`

// On the new machine. asked: the request it waits for, so the page does not show its code a second time.
export function AddMachine({ chat, where, linked, asked, done }: { chat: Chat; where: string; linked?: boolean; asked: (id: string) => void; done: () => void }) {
  const [now, setNow] = React.useState<Add | null>(null)
  const tell = React.useRef({ asked, done }); tell.current = { asked, done }
  const take = (r: { status: number; body?: any } | null) => { if (r && r.status < 300 && r.body?.phase) setNow(r.body as Add) }
  const going = GOING.includes(now?.phase ?? "")
  React.useEffect(() => { void send(chat, { add: null }).then(take) }, [chat])
  React.useEffect(() => {
    if (!going) return
    let over = false
    const t = setInterval(() => void send(chat, { add: null }).then((r) => { if (!over) take(r) }), 1000)
    return () => { over = true; clearInterval(t) }
  }, [chat, going])
  React.useEffect(() => { if (now?.id) tell.current.asked(now.id) }, [now?.id])
  React.useEffect(() => { if (now?.phase === "done") tell.current.done() }, [now?.phase])
  // An older P9 on this machine has no such button.
  if (!now) return null
  const start = (to?: string) => { setNow({ phase: "address" }); void send(chat, { add: to ?? true }).then((r) => (r && r.status < 300 ? take(r) : setNow({ phase: "failed", error: "no-answer" }))) }
  const stop = () => { setNow({ phase: "idle" }); void send(chat, { add: false }) }
  const cancel = <Button size="sm" variant="ghost" onClick={stop}>Cancel</Button>
  if (now.phase === "waiting") {
    return (
      <div data-slot="add-machine" data-phase="waiting" role="status" className="my-2 flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
        <p className="font-mono text-2xl font-semibold tracking-widest">{now.code}</p>
        <p>Approve this on any of your other machines or your phone.</p>
        <p className="text-xs text-muted-foreground">P9 asked {now.on}. The request shows there, on the machines linked with it, and on a phone signed in to one of them.</p>
        <div className="flex flex-wrap gap-2">{now.others?.map((m) => <Button key={m.address} size="sm" variant="outline" onClick={() => start(m.address)}>Ask {m.name} instead</Button>)}{cancel}</div>
      </div>
    )
  }
  if (now.phase === "step") return <StepCard step={now.error ?? ""} link={now.link} command={now.command} where={where} again={() => start()}>{cancel}</StepCard>
  const said = now.phase === "address" ? "Getting this machine's private address. The first time can take a few minutes."
    : now.phase === "looking" ? "Looking for P9 on your other computers…" : now.phase === "asking" ? `Asking ${now.on}…`
    : now.phase === "done" ? `Linked with ${now.on}. Your other machines join by themselves.`
    : now.phase === "failed" ? failed(now) : "Turns on this machine's private address and asks one of your other machines. You approve it there or on your phone."
  return (
    <div data-slot="add-machine" data-phase={now.phase} role={now.phase === "idle" ? undefined : now.phase === "failed" ? "alert" : "status"}>
      <Row title="Add this machine to my others" note={said}>
        {going ? cancel : <Button size="sm" variant={linked ? "outline" : "default"} aria-label={now.phase === "failed" ? undefined : "Add this machine to my others"} onClick={() => start()}>{now.phase === "failed" ? "Try again" : "Add"}</Button>}
      </Row>
    </div>
  )
}

// What still joins, and the pairs that are not linked, with one press to link them.
export function GroupLines({ chat, group, can, done }: { chat: Chat; group: Group; can: boolean; done: () => void }) {
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState("")
  // One line a machine: the one in the most pairs first, so a machine linked with one of three reads as one line.
  const lines: { one: Member; others: Member[] }[] = []
  for (let left = group.gaps; left.length;) {
    const count = (id: string) => left.filter((pair) => pair.some((m) => m.id === id)).length
    const one = left.flat().reduce((best, m) => (count(m.id) > count(best.id) ? m : best))
    lines.push({ one, others: left.filter((pair) => pair.some((m) => m.id === one.id)).map(([a, b]) => (a.id === one.id ? b : a)) })
    left = left.filter((pair) => !pair.some((m) => m.id === one.id))
  }
  const linkThem = async ({ one, others }: (typeof lines)[number]) => {
    setBusy(true); setNote("")
    const r = await send(chat, { join: one.id, with: others.map((m) => m.id) })
    setBusy(false)
    if (r?.status !== 200) setNote(r?.body?.error === "removed-there" ? "P9 can't link them from here. Press Link them on the machine linked with both. If it isn't shown there, add this machine again." : r?.body?.error === "machine-offline" ? "The machine that is linked with both is offline. Try again when it is back on." : "P9 could not link them. Try again in a moment.")
    done()
  }
  return (
    <>
      {group.joining.map((j) => {
        const [a, b] = j.names.map((n) => n ?? "another machine"), late = j.late.includes(j.a) ? a : b
        return <p key={j.a + j.b} data-slot="machine-joining" data-why={j.why} className="py-1.5 text-xs text-muted-foreground">
          {j.why === "old" ? `Update P9 on ${late}, then it links with ${late === a ? b : a} by itself.`
            : j.why === "offline" ? `${a} and ${b}: joins when ${late} is back on.`
            : j.why === "no-address" ? `${a} and ${b} link once Private https address is on on both.` : `Linking ${a} with ${b}…`}
        </p>
      })}
      {lines.map((l) => (
        <div key={l.one.id} data-slot="machine-gap" className="flex flex-wrap items-center gap-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1 basis-48">{l.one.name} is not linked with {and(l.others.map((m) => m.name))}.</span>
          {can && <Button size="sm" variant="outline" disabled={busy} onClick={() => void linkThem(l)}>Link them</Button>}
        </div>
      ))}
      {note && <p role="alert" className="py-1.5 text-xs text-destructive">{note}</p>}
    </>
  )
}

// also: the machines this one added, which stay unless ticked. all: off every machine; else this link alone.
export function RemoveMachine({ name, added, old, busy, close, remove }: { name: string; added: Member[]; old: Member[]; busy: boolean; close: () => void; remove: (all: boolean, also: string[]) => void }) {
  const [also, setAlso] = React.useState(false)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="remove-machine" className="sm:max-w-md">
        <DialogTitle>Remove {name} from your machines?</DialogTitle>
        <DialogDescription className="text-sm">Every one of your machines stops sharing chats and devices with it now. One that is off does so when it is back on.</DialogDescription>
        {added.length > 0 && <label className="flex items-start gap-2 text-sm"><Checkbox checked={also} onCheckedChange={(v) => setAlso(!!v)} />
          <span>Also remove what {name} added: {and(added.map((m) => m.name))}</span></label>}
        {old.length > 0 && <p className="text-sm">{and(old.map((m) => m.name))} {old.length > 1 ? "have" : "has"} an older P9, which stays linked with {name} until you unlink it there.</p>}
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
          <Button variant="outline" disabled={busy} onClick={() => remove(false, [])}>Only unlink from this machine</Button>
          <Button variant="destructive" disabled={busy} onClick={() => remove(true, also ? added.map((m) => m.id) : [])}>Remove from my machines</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// The same card in a notice's window (bell.tsx). It reads the request itself, so one answered elsewhere says so.
export function JoinNotice({ id, close }: { id: string; close: () => void }) {
  const [now, setNow] = React.useState<{ ask?: Ask; group: Group } | null>(null)
  const [bad, setBad] = React.useState(false)
  const read = React.useCallback(() => ownCall("machineLink", {}).then((r: any) => {
    if (r?.status !== 200 || !r.body?.group) return setBad(true)
    setBad(false)
    setNow({ group: r.body.group, ask: [...r.body.requests, ...r.body.group.asks].find((a: Ask) => a.id === id) })
  }, () => setBad(true)), [id])
  React.useEffect(() => { void read(); const t = setInterval(read, 5000); return () => clearInterval(t) }, [read])
  if (!now) return <p role={bad ? "alert" : "status"} className="text-sm">{bad ? "P9 could not read the request. It is also in Settings, Remote Connect, Your machines." : "Reading the request…"}</p>
  if (!now.ask) return <div className="flex flex-wrap items-center gap-2 text-sm"><p className="flex-1">This request was answered or has expired.</p><Button size="sm" variant="outline" onClick={close}>Close</Button></div>
  return <JoinCard ask={now.ask} group={now.group} chat={ownCall} titled done={() => void read()} />
}

// The finished setup's one quiet line: only where another of the user's computers answers as P9 and none is linked yet.
export function AddFromSetup() {
  const [names, setNames] = React.useState<string[]>([])
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => { void send(ownCall, { nearby: true }).then((r) => { if (r?.status === 200 && Array.isArray(r.body?.names)) setNames(r.body.names) }) }, [])
  if (open) return <AddMachine chat={ownCall} where="This computer" asked={() => {}} done={() => {}} />
  if (!names.length) return null
  return <p data-slot="setup-add-machine" className="text-xs text-muted-foreground">Already use P9 on another computer? <Button variant="link" size="sm" className="h-auto p-0 text-xs"
    onClick={() => void send(ownCall, { add: true }).then(() => setOpen(true))}>Add this one to it.</Button></p>
}
