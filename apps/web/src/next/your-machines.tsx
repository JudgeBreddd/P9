// Settings > Your machines: shows every machine on this client with its mono icon, status, version check,
// Hold switch, unlinking, and linking a machine: over ssh or with a 6-digit code in the window (link-machine.tsx), with the code on a signed-in phone.
// Lazy-loaded inside Settings so startup JS carries none of it.
import * as React from "react"
import { CircleHelpIcon } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Row, Pick } from "./settings"
import { Box } from "./settings-box"
import { MachineIcon } from "./machine-icon"
import { subscribeCatalog, normalizeAddress, expandAddress, bareName, type MachineEntry, type MachineCatalog } from "./machines.mjs"
import { addLinkedPeers } from "./peer-auth.mjs"
import { ownChat } from "./phone-chat.mjs"
import { PrivateAddress } from "./private-address"
import { noLocal } from "./keys.mjs"
import { MachineList, LinkProgress, useSshLink, running, codeCan, linkWhy, nameCan, whyByCode, hostOf, nameOf, requestFailed, type Job, type Machine, type Tailnet } from "./link-machine"
import { AddMachine, at, GroupLines, JoinCard, RemoveMachine, type Ask, type Group } from "./join-machine"

// level: what that machine's agents may do on this one; a P9 from before it sends none.
type Level = "read" | "tasks" | "full"
type LinkRecord = { machineId: string; name: string; origin: string | null; state: string; created: number; level?: Level; introducedBy?: string | null }
type LinkRequest = { id: string; machineId: string; name: string; origin: string | null; code: string; state: string; expires: number; members?: { id: string; name: string }[] }
// why: what ssh could not do, when P9 asks with a code because of it.
type PendingOutbound = { requestId: string; code: string; peerName: string; peerOrigin: string; why?: string }

const p9 = () => (window as { p9?: { chat?: (action: string, body?: unknown) => Promise<{ status: number; body?: any }>; openDocs?: (section: string) => Promise<unknown>; server?: () => Promise<{ host?: string } | null> } }).p9
const GUIDE = "https://github.com/JudgeBreddd/P9/blob/main/docs/guide.md#your-machines"
const HELP = "How to link a machine"

// Said in place of the buttons in a window that another machine opened here through a link: this machine refuses it those.
export const LINKED_WINDOW = "This page is signed in from a linked machine, so it can only look. To change devices or links, use this machine or a phone signed in to it."

// One switch for every setting that follows the user (server fleet-settings.mjs). A P9 without it, or one this page can't
// read, shows none. Read again with the links, as another machine can turn it too.
function SameSettings({ chat, links }: { chat: NonNullable<ReturnType<typeof ownChat>>; links: LinkRecord[] }) {
  const [on, setOn] = React.useState<boolean | null>(null)
  const [ask, setAsk] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState("")
  const working = React.useRef(false)
  React.useEffect(() => {
    let over = false
    if (!working.current) chat("machineLink", { settings: null }).then((r: any) => { if (!over && !working.current) setOn(r?.status === 200 ? r.body.on === true : null) }, () => {})
    return () => { over = true }
  }, [chat, links])
  if (on === null) return null
  const turn = async (want: boolean) => {
    working.current = true; setBusy(true); setNote("")
    const r: any = await import("./fleet-window").then((m) => m.turnSettings(want)).catch(() => null)
    working.current = false; setBusy(false); setAsk(false)
    if (r?.status === 200) setOn(r.body.on === true); else setNote("P9 did not change that; try again in a moment.")
  }
  return (
    <div data-slot="same-settings" className="flex flex-col">
      <Box title="Same settings on all my machines" on={on} busy={busy} change={() => (on ? void turn(false) : setAsk(!ask))}
        note={on ? "A setting changed on one linked machine changes on all of them. Off: each machine keeps what it has." : "Off: each machine keeps its own settings."} />
      {ask && !on && (
        <div role="group" aria-label="Same settings on all my machines" className="flex flex-wrap items-center gap-2 pb-2 text-sm">
          <span className="min-w-0 flex-1 basis-48">Your other machines will use this machine's settings.</span>
          <span className="ml-auto flex gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsk(false)}>Cancel</Button>
            <Button size="sm" disabled={busy} onClick={() => void turn(true)}>{busy ? "Turning on…" : "Turn on"}</Button>
          </span>
        </div>
      )}
      {note && <p role="alert" className="pb-2 text-xs text-destructive">{note}</p>}
    </div>
  )
}

// What a linked machine's agents may do on this one, a row for each. It is this machine's own choice: the other way round is
// set there. Only the computer itself raises one; a phone is offered what it may pick, the same or less.
const LEVELS: [Level, string, string][] = [
  ["read", "Read only", "can read the chats here, and start nothing."],
  ["tasks", "Delegated tasks", "can read the chats here, start workers here, and message and stop the workers they started. You answer a worker's approvals here."],
  ["full", "Full", "can read, message, stop and archive any chat here, start workers here, and pass on the approvals you say yes to there."],
]
function LinkLevels({ chat, links, isDesktop, done }: { chat: NonNullable<ReturnType<typeof ownChat>>; links: LinkRecord[]; isDesktop: boolean; done: () => void }) {
  const [busy, setBusy] = React.useState("")
  const [note, setNote] = React.useState("")
  const set = async (l: LinkRecord, to: Level) => {
    if (to === "full" && !confirm(`Give agents on ${l.name} full access to the chats on this machine? They can then message, stop and archive any of them.`)) return
    setBusy(l.machineId); setNote("")
    const r: any = await chat("machineLink", { level: l.machineId, to }).catch(() => null)
    setBusy("")
    if (r?.status !== 200) setNote(r?.body?.error === "desktop-only" ? "Only this computer can allow more. Change it in the P9 window there." : `Could not change that for ${l.name}. Try again in a moment.`)
    done()
  }
  return (
    <div data-slot="link-levels" className="flex flex-col py-2">
      <p className="pb-1 text-xs font-medium">What agents on your other machines may do here</p>
      {links.map((l) => {
        const at = LEVELS.findIndex(([v]) => v === l.level)
        return at < 0 ? null : (
          <Row key={l.machineId} title={l.name} note={`Agents on ${l.name} ${LEVELS[at][2]}`}>
            <Pick label={`What agents on ${l.name} may do here`} value={LEVELS[at][0]} off={busy === l.machineId}
              choices={LEVELS.slice(0, isDesktop ? undefined : at + 1).map(([v, name]) => [v, name])} change={(v) => void set(l, v as Level)} />
          </Row>
        )
      })}
      {note && <p role="alert" className="text-xs text-destructive">{note}</p>}
    </div>
  )
}

export function YourMachines({ turned }: { turned?: () => void } = {}) {
  const [cat, setCat] = React.useState<MachineCatalog | null>(null)
  const [list, setList] = React.useState<MachineEntry[]>([])
  const [busy, setBusy] = React.useState<Record<string, boolean>>({})
  const [note, setNote] = React.useState("")
  const [links, setLinks] = React.useState<LinkRecord[]>([])
  const [requests, setRequests] = React.useState<LinkRequest[]>([])
  // A P9 from before groups sends none, and links two machines at a time.
  const [group, setGroup] = React.useState<Group | null>(null)
  const [removing, setRemoving] = React.useState<MachineEntry | null>(null)
  const [peerUrl, setPeerUrl] = React.useState("")
  const [linking, setLinking] = React.useState(false)
  const [outbound, setOutbound] = React.useState<PendingOutbound | null>(null)
  const [tailnet, setTailnet] = React.useState<Tailnet | null>(null)
  const suffix = tailnet?.suffix ?? null
  // The machine this window shows, when that is not the computer in front of the user.
  const [where, setWhere] = React.useState("")
  const asked = React.useRef<Promise<string | null> | null>(null)
  // reads: this page is another machine's window here (LINKED_WINDOW); null until the first answer, and never in the
  // desktop's own window. lost: addresses this page may not reach, as it was
  // opened before they were linked (a phone's page carries the addresses it may ask).
  const [reads, setReads] = React.useState<boolean | null>(() => p9()?.chat ? false : null)
  const [lost, setLost] = React.useState<string[]>([])
  const [chat] = React.useState(ownChat)
  const isDesktop = Boolean(p9()?.chat), canLink = Boolean(chat) && reads === false

  // The tailnet's name and, in the window, the person's machines on it. Asked when this opens there and when the address field is
  // first used on a phone; a name that could not be read is asked again.
  const readTailnet = () => (asked.current ??= Promise.resolve(chat?.("machineLink", { tailnet: true }))
    .catch(() => null)
    .then((r: any) => {
      const found: Tailnet | null = r?.status === 200 && r.body ? { ...r.body, suffix: typeof r.body.suffix === "string" ? r.body.suffix : null } : null
      if (found) setTailnet(found)
      if (!found?.suffix) asked.current = null
      return found?.suffix ?? null
    }))
  const lookAgain = () => { asked.current = null; void readTailnet() }

  React.useEffect(() => {
    let unsubList: (() => void) | null = null
    const unsubCat = subscribeCatalog((next: MachineCatalog | null) => {
      unsubList?.()
      unsubList = null
      setCat(next)
      if (next) {
        next.retryUnavailable()
        setList(next.list())
        unsubList = next.subscribe((items: MachineEntry[]) => setList(items))
      } else {
        setList([])
      }
    })
    return () => { unsubList?.(); unsubCat() }
  }, [])

  // Codes this page is done with: a list read before that must not bring one back.
  const over = React.useRef(new Set<string>())
  const endCode = (id: string) => { over.current.add(id); setOutbound((now) => (now?.requestId === id ? null : now)) }
  // A code another request takes the place of: P9 stops waiting for it too, so approving it later links nothing.
  const shown = React.useRef(outbound)
  shown.current = outbound
  // A list read can show the next request before its own answer is here: that one stays.
  const replaceCode = (next?: string) => {
    const id = shown.current?.requestId
    if (!id || id === next) return
    endCode(id)
    void chat?.("machineLink", { cancel: id }).catch(() => {})
  }
  const catRef = React.useRef<MachineCatalog | null>(null)
  catRef.current = cat
  const loadLinks = React.useCallback(() => {
    chat?.("machineLink", {}).then((r: any) => {
      if (r?.status !== 200 || !r.body) return
      setReads(!!r.body.self?.startsWith("link:"))
      const next: LinkRecord[] = Array.isArray(r.body.links) ? r.body.links : []
      setLinks(next)
      // A link approved here, or one whose address changed, shows up without a restart; one ended on either side goes.
      addLinkedPeers(catRef.current, next)
      setGroup(r.body.group?.me ? r.body.group : null)
      setRequests(Array.isArray(r.body.requests) ? r.body.requests : [])
      // P9 finishes a link with this page closed; opened again while one waits, it shows that code.
      const last = r.body.outbound?.findLast((o: { id: string }) => !over.current.has(o.id))
      if (last) setOutbound((now) => now ?? { ...last, requestId: last.id })
    }).catch(() => {})
  }, [chat])

  React.useEffect(() => {
    const blocked = (e: SecurityPolicyViolationEvent) => { try { const { origin } = new URL(e.blockedURI); setLost((l) => l.includes(origin) ? l : [...l, origin]) } catch {} }
    document.addEventListener("securitypolicyviolation", blocked)
    return () => document.removeEventListener("securitypolicyviolation", blocked)
  }, [])

  React.useEffect(() => {
    if (!chat) return
    loadLinks()
    if (isDesktop) void readTailnet()
    p9()?.server?.().then((x) => setWhere(x?.host ?? ""), () => {})
    const timer = setInterval(loadLinks, 5000)
    return () => clearInterval(timer)
  }, [chat, loadLinks])

  // Poll the peer's approval while an outbound 6-digit link code is waiting.
  React.useEffect(() => {
    if (!outbound || !chat) return
    let dead = false
    const warning = `P9 could not check or finish the link with ${outbound.peerName}. Check that P9 and Tailscale are running on both machines. P9 will keep checking until the request expires.`
    const check = async () => {
      const r = await chat("machineLink", { complete: outbound.requestId }).catch(() => null)
      if (dead) return
      if (r?.status === 200 && r.body?.link) {
        const link = r.body.link as LinkRecord
        endCode(outbound.requestId)
        setPeerUrl("")
        setNote("")
        if (cat && link.origin) cat.addMachine({ id: link.machineId, address: link.origin, name: link.name })
        loadLinks()
      } else if (r?.status === 404) {
        endCode(outbound.requestId)
        setNote(r.body?.error === "removed-meanwhile" ? `A machine was removed while the request to ${outbound.peerName} waited, so nothing was linked. Start a new request to try again.` : `The request to link ${outbound.peerName} expired or was refused. Start a new request to try again.`)
      } else if (r?.status === 409) {
        endCode(outbound.requestId)
        setNote(`${outbound.peerName} is already linked to this machine.`)
      } else if (!r || r.status >= 400 && r.body?.error !== "approval-required") {
        setNote(warning)
      } else setNote((current) => current === warning ? "" : current)
    }
    // A phone may send 600 changes an hour, and each check is one: slower there.
    const timer = setInterval(() => void check(), isDesktop ? 2000 : 4000)
    return () => { dead = true; clearInterval(timer) }
  }, [outbound, chat, isDesktop, cat, loadLinks])

  // Where the 6-digit request goes for a machine: the address typed or picked here, or the one the list has for that name.
  const target = React.useRef<{ host: string; origin: string; typed: boolean } | null>(null)
  const originOf = (job: Job) => {
    if (target.current?.host === hostOf(job)) return target.current.origin
    const address = tailnet?.machines?.find((m) => m.host === hostOf(job))?.address
    return expandAddress(address ?? hostOf(job), suffix)
  }
  const ssh = useSshLink((job, mine) => {
    if (job.phase === "done") { setPeerUrl(""); loadLinks() }
    if (job.phase === "cancelled" && job.updating) setNote(`P9 on ${nameOf(job)} goes on updating by itself. Link it again when it is done.`)
    const origin = mine && codeCan(job) && !nameCan(job) ? originOf(job) : null // a name to type comes before the code
    if (origin) { ssh.clear(); void askCode(origin, job) }
  })

  if (!cat || (!list.length && !chat)) return null

  const linkedIds = new Set(links.map((l) => l.machineId))
  // Over ssh the new machine joins the ones named above the list too.
  const joins = group && links.length ? { with: links.map((l) => l.machineId) } : {}
  const linkedHosts = new Set(links.flatMap((l) => (l.origin ? [new URL(l.origin).hostname] : [])))
  const busyLinking = linking || running(ssh.job)
  const cut = list.filter((m) => linkedIds.has(m.id) && lost.includes(m.address))

  // Hold keeps the machine out of new-chat choices: the box's machine chip lists it as on hold, and New chat passes it over.
  const toggleHold = async (m: MachineEntry, hold: boolean) => {
    setBusy((b) => ({ ...b, [m.id]: true }))
    setNote("")
    const r = await cat.setHold(m.id, hold)
    setBusy((b) => ({ ...b, [m.id]: false }))
    if (!r.ok) setNote(`Could not update Hold on ${m.name}: ${r.error || "no answer from P9"}.`)
  }

  const recheck = async (m: MachineEntry) => {
    setBusy((b) => ({ ...b, [m.id]: true }))
    setNote("")
    await cat.recheck(m.id)
    setBusy((b) => ({ ...b, [m.id]: false }))
  }

  const removeOrUnlink = async (m: MachineEntry) => {
    if (chat && linkedIds.has(m.id)) {
      if (group) return setRemoving(m)
      if (!confirm(`Unlink ${m.name}? Both machines stop sharing sessions and devices immediately.`)) return
      setBusy((b) => ({ ...b, [m.id]: true }))
      setNote("")
      const r = await chat("machineLink", { unlink: m.id }).catch(() => null)
      setBusy((b) => ({ ...b, [m.id]: false }))
      if (r?.status !== 200) { setNote(`Could not unlink ${m.name}. Try again in a moment.`); return }
      cat.removeMachine(m.id)
      loadLinks()
      if (r.body?.peerNotified === false) setNote(`Unlinked ${m.name} here, but it could not be reached. Unlink this machine on ${m.name} too once it is back online.`)
      return
    }
    cat.removeMachine(m.id)
  }

  // all: off every machine of the group; else this machine's own link with it.
  const removeLinked = async (m: MachineEntry, all: boolean, also: string[]) => {
    setBusy((b) => ({ ...b, [m.id]: true })); setNote("")
    const r = await chat?.("machineLink", all ? { remove: m.id, also } : { unlink: m.id }).catch(() => null)
    setBusy((b) => ({ ...b, [m.id]: false })); setRemoving(null)
    if (r?.status !== 200) return setNote(`Could not remove ${m.name}. Try again in a moment.`)
    for (const id of [m.id, ...also]) cat.removeMachine(id)
    loadLinks()
    if (r.body?.peerNotified === false) setNote(all ? `Removed ${m.name}. It could not be reached, so P9 there still lists your machines until it is back on, but none of them lets it in.`
      : `Unlinked ${m.name} here, but it could not be reached. Unlink this machine on ${m.name} too once it is back online.`)
  }

  const startLink = async (e: React.SyntheticEvent) => {
    e.preventDefault()
    setLinking(true)
    setNote("")
    const shown = normalizeAddress(peerUrl) ?? expandAddress(peerUrl, suffix)
    const clean = shown ?? expandAddress(peerUrl, await readTailnet())
    // An address that only now expanded has not been on screen yet: show it and wait for the next press.
    if (clean && !shown) { setLinking(false); return }
    if (!clean) {
      setLinking(false)
      setNote(bareName(peerUrl)
        ? "P9 could not read this tailnet's name. Enter the full https address, for example https://my-server.tail1234.ts.net."
        : "Enter the other machine's https address (for example https://machine.tailnet.ts.net).")
      return
    }
    const host = new URL(clean).hostname
    await (isDesktop ? linkTo(tailnet?.machines?.find((m) => m.address === host)?.host ?? host, clean, true) : askCode(clean, undefined, true))
    setLinking(false)
  }

  // Over ssh first; the 6-digit code when the P9 here is older or ssh can't take that name.
  const linkTo = async (host: string, origin: string, typed = false) => {
    setNote("")
    replaceCode()
    target.current = { host, origin, typed }
    const started = await ssh.start({ ssh: host, ...joins })
    if (started === "no-answer") setNote(`This P9 did not answer when starting the link to ${host}. Try again in a moment.`)
    else if (started !== "started") await askCode(origin)
  }

  // job: the ssh link that failed first. Its reason is said when there is no code either, or next to a code that works. typed:
  // the address is one the person typed, so its port can be what is missing.
  const askCode = async (clean: string, job?: Job, typed = target.current?.typed && target.current.origin === clean) => {
    const why = job && linkWhy(job, true)
    const r = await chat?.("machineLink", { origin: clean }).catch(() => null)
    if (r?.status === 201 && r.body?.requestId && r.body?.code) {
      replaceCode(r.body.requestId)
      setOutbound({ requestId: r.body.requestId, code: r.body.code, peerName: r.body.peerName || clean, peerOrigin: r.body.peerOrigin || clean, why: job && whyByCode(job) })
    } else {
      const refused: Record<string, string> = {
        "already-linked": `${clean} is already linked to this machine.`,
        "self-link": `${clean} is this machine.`,
        "too-many-pending": `Too many requests are waiting to start the link to ${clean}. Approve or refuse pending requests, or try again in 10 minutes.`,
        "rate-limited": `${clean} has had too many link requests. Try again in 5 minutes.`,
        // What a P9 from before linking answers to every call it does not know.
        "login-required": `${clean} runs a P9 that is too old to link. Update P9 there, then try again.`,
        "invalid-origin": "Enter the other machine's https address (for example https://machine.tailnet.ts.net).",
        "name-not-found": `P9 could not look up the name ${new URL(clean).hostname}. Check the spelling, and that Tailscale is on here and lists that machine.`,
        "peer-unreachable": `${clean} did not answer. Make sure that machine is on and Private https address is on there${!typed || new URL(clean).port ? "" : ", or add its port, for example my-server:8445"}.`,
      }
      // ssh got in to a Mac and found no P9 running: that is why its address does not answer, and all there is to say.
      if (why && job?.error === "mac-not-found" && r?.body?.error === "peer-unreachable") return setNote(why)
      // P9 turns the address on by itself only once it is in, so the code needs it on already.
      if (why && job && nameCan(job) && r?.body?.error === "peer-unreachable") return setNote(why + ", and P9 there gave no code. For a code, turn on Private https address in P9 there.")
      setNote((Object.hasOwn(refused, r?.body?.error) ? refused[r.body.error] : requestFailed(clean)) + (why ? " " + why.replace(/[.]?$/, ".") : ""))
    }
  }

  const cancelCode = async ({ requestId, peerName }: PendingOutbound) => {
    endCode(requestId)
    setNote(`Cancelled here. If ${peerName} still shows the request, refuse it there.`)
    const r = await chat?.("machineLink", { cancel: requestId }).catch(() => null)
    if (r?.status === 409) { setNote(`${peerName} was approved first, so it is linked. Unlink it above to undo that.`); loadLinks() }
    else if (r?.status !== 200 && r?.status !== 404) setNote(`P9 did not answer, so approving the code on ${peerName} can still link it. Refuse it there.`)
  }

  const startSsh = async (body: Parameters<typeof ssh.start>[0]) => {
    setNote("")
    const started = await ssh.start({ ...body, ...joins })
    if (started !== "started") setNote(started === "refused" ? `P9 could not start the SSH link to ${body.ssh}. Check the user name${body.password ? " and password" : ""}, then try again.` : `This P9 did not answer when starting the link to ${body.ssh}. Try again in a moment.`)
  }

  const answerRequest = async (req: LinkRequest, approve: boolean) => {
    setNote("")
    if (!chat) return
    const r = await (approve
      ? chat("machineLink", { approve: req.id })
      : chat("machineLink", { refuse: req.id })).catch(() => null)
    if (r?.status !== 200) setNote(`Could not ${approve ? "approve" : "refuse"} the link request from ${req.name}. If it expired, start a new request on ${req.name}.`)
    loadLinks()
  }

  // Who brought a machine in, when that was not this one.
  const addedBy = (id: string) => {
    const link = links.find((l) => l.machineId === id), by = link?.introducedBy && links.find((l) => l.machineId === link.introducedBy)?.name
    return link?.introducedBy ? ` · Added by ${by ?? "a machine you removed"}, ${new Date(link.created).toLocaleDateString([], { month: "short", day: "numeric" })}` : ""
  }

  // Shown before linking, when what was typed is not already the address.
  const expanded = normalizeAddress(peerUrl) ? null : expandAddress(peerUrl, suffix)

  return (
    <div data-slot="settings-machines" className="flex flex-col divide-y divide-border">
      <div className="flex items-center gap-1 pt-3 pb-1">
        <span className="text-xs font-medium text-muted-foreground">Your machines</span>
        <Tooltip>
          <TooltipTrigger aria-label={HELP} render={p9()?.openDocs
            ? <Button variant="ghost" size="icon-xs" onClick={() => void p9()?.openDocs?.("your-machines").catch(() => setNote("The docs did not open."))} />
            : <a className={buttonVariants({ variant: "ghost", size: "icon-xs" })} href={GUIDE} target="_blank" rel="noreferrer" />}>
            <CircleHelpIcon />
          </TooltipTrigger>
          <TooltipContent>{HELP}</TooltipContent>
        </Tooltip>
      </div>
      {isDesktop && <PrivateAddress turned={turned} />}
      {list.map((m) => {
        const statusText = m.status === "connected" ? (m.version ? `Connected · v${m.version}` : "Connected")
          : m.status === "outdated" ? (m.error || "too old: update first, then connect")
          : m.status === "connecting" ? "Connecting…"
          : (m.error || "Offline")
        const statusClass = m.status === "connected" ? "text-success"
          : m.status === "outdated" || m.status === "offline" ? "text-destructive"
          : "text-muted-foreground"
        const linked = linkedIds.has(m.id)
        return (
          <Row key={m.id} title={m.name} note={m.local ? noLocal() ? "The machine this window works on" : "This computer" : m.address + addedBy(m.id)}>
            <div data-slot="machine-row" data-machine={m.id} data-status={m.status} className="flex flex-wrap items-center gap-3">
              <MachineIcon icon={m.icon} kind={m.kind} className="size-4" />
              <span data-slot="machine-status" className={"text-xs font-medium " + statusClass}>{statusText}</span>
              {m.status === "connected" && (
                <label title="Keeps this machine out of new-chat choices, on this machine only" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Checkbox
                    aria-label={"Hold " + m.name}
                    checked={m.hold}
                    disabled={!!busy[m.id]}
                    onCheckedChange={(v) => void toggleHold(m, !!v)}
                  />
                  <span>Hold</span>
                </label>
              )}
              {(m.status === "outdated" || m.status === "offline") && (
                <Button variant="outline" size="sm" disabled={!!busy[m.id]} onClick={() => void recheck(m)}>Recheck</Button>
              )}
              {!m.local && !(reads && linked) && (
                <Button variant="ghost" size="sm" disabled={!!busy[m.id]} aria-label={(linked ? "Unlink machine " : "Remove machine ") + m.name} onClick={() => void removeOrUnlink(m)}>
                  {linked ? "Unlink" : "Remove"}
                </Button>
              )}
            </div>
          </Row>
        )
      })}
      {reads && <p className="py-1.5 text-xs text-muted-foreground">{LINKED_WINDOW}</p>}
      {chat && group && <GroupLines chat={chat} group={group} can={canLink} done={loadLinks} />}
      {removing && <RemoveMachine name={removing.name} added={links.filter((l) => l.introducedBy === removing.id).map((l) => ({ id: l.machineId, name: l.name }))} old={(group?.members ?? []).filter((m) => m.old && m.id !== removing.id)} busy={!!busy[removing.id]}
        close={() => setRemoving(null)} remove={(all, also) => void removeLinked(removing, all, also)} />}
      {canLink && chat && links.length > 0 && <SameSettings chat={chat} links={links} />}
      {canLink && chat && links.some((l) => l.level) && <LinkLevels chat={chat} links={links} isDesktop={isDesktop} done={loadLinks} />}
      {chat && group && requests.length + group.asks.length > 0 && (
        <div data-slot="machine-link-requests" className="flex flex-col gap-2 py-2">
          {[...requests, ...group.asks].map((ask: Ask) => <JoinCard key={ask.id} ask={ask} group={group} chat={chat} can={canLink} done={loadLinks} />)}
        </div>
      )}
      {chat && !group && requests.length > 0 && (
        <div data-slot="machine-link-requests" className="flex flex-col py-2">
          <p className="pb-1 text-xs font-medium">Waiting to link</p>
          {requests.map((req) => (
            <Row key={req.id} title={req.name} note={(req.state === "approved" ? `Approved · waiting for ${req.name} to finish, until ${at(req.expires)}` : `Code ${req.code} · asks until ${at(req.expires)}. Approve only if ${req.name} shows this code.`) + (req.origin ? ` It says it is at ${req.origin}.` : "")}>
              {canLink && <div className="flex gap-2">
                {req.state === "pending" && <Button size="sm" aria-label={"Approve machine " + req.name} onClick={() => void answerRequest(req, true)}>Approve</Button>}
                <Button variant="outline" size="sm" aria-label={"Refuse machine " + req.name} onClick={() => void answerRequest(req, false)}>Refuse</Button>
              </div>}
            </Row>
          ))}
        </div>
      )}
      {canLink && outbound && (
        <div data-slot="machine-link-code" className="flex items-center justify-between gap-3 py-2 text-xs">
          <div className="space-y-1">
            <p className="text-sm">Approve code <strong className="font-mono">{outbound.code}</strong> on {outbound.peerName} to finish.</p>
            {outbound.why && <p className="text-muted-foreground">{outbound.why.replace(/[.]?$/, ".")}</p>}
            <p className="text-muted-foreground">If that P9 window is showing another machine, switch it to This computer first. Open Settings → Remote Connect → Your machines and approve the matching code.</p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void cancelCode(outbound)}>Cancel</Button>
        </div>
      )}
      {canLink && chat && isDesktop && <AddMachine chat={chat} where={where} linked={links.length > 0} asked={endCode} done={loadLinks} />}
      {canLink && (
        <div data-slot="machine-link" className="flex flex-col">
          <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Link a machine</span>
          {isDesktop && <p className="py-1.5 text-xs text-muted-foreground">Linking turns on the private HTTPS address. If a Linux machine has no P9, linking over SSH installs the full app there to run all the time.</p>}
          {isDesktop && group && links.length > 0 && <p data-slot="machine-link-joins" className="pb-1.5 text-xs">A machine linked over SSH is also linked with: {links.map((l) => l.name + (group.members.find((m) => m.id === l.machineId)?.online === false ? " (offline, joins when it is back)" : "")).join(", ")}.</p>}
          {isDesktop && tailnet && <MachineList tailnet={tailnet} linked={linkedHosts} busy={busyLinking} where={where} again={lookAgain} pick={(m: Machine) => void linkTo(m.host, "https://" + m.address)} />}
          {ssh.job && <LinkProgress key={ssh.job.phase + ssh.job.error} job={ssh.job} where={where} start={(body) => void startSsh(body)} cancel={ssh.cancel} dismiss={ssh.clear}
            code={originOf(ssh.job) ? () => { const job = ssh.job!; const origin = originOf(job)!; ssh.clear(); void askCode(origin, job.phase === "failed" ? job : undefined) } : undefined} />}
          <form className="flex items-center gap-2 py-2" onSubmit={(e) => void startLink(e)}>
            <Input value={peerUrl} onChange={(e) => setPeerUrl(e.currentTarget.value)} onFocus={() => void readTailnet()} placeholder="Machine name or https address" aria-label="Machine address to link" maxLength={256} autoComplete="off" spellCheck={false} className="flex-1" />
            <Button type="submit" disabled={busyLinking}>{busyLinking ? "Linking…" : "Link machine"}</Button>
          </form>
        </div>
      )}
      {canLink && expanded && <p data-slot="machine-link-preview" className="py-1.5 text-xs text-muted-foreground">Will link to <span className="font-mono break-all">{expanded}</span>{!new URL(expanded).port && ", on the port P9 uses there"}</p>}
      {cut.length > 0 && (
        <div data-slot="machine-reload" role="status" className="flex items-center gap-3 py-1.5 text-xs">
          <span className="flex-1">Linked. This page was opened before that, so reload P9 to use {cut.map((m) => m.name).join(" and ")} here.</span>
          <Button variant="outline" size="sm" onClick={() => location.reload()}>Reload</Button>
        </div>
      )}
      {note && <p role="alert" className="py-1.5 text-xs text-destructive">{note}</p>}
    </div>
  )
}
