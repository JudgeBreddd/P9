// Settings > Your machines: shows every machine on this client with its mono icon, status, version check,
// Hold switch, and (on desktop) linking/unlinking machines via 6-digit approval.
// Lazy-loaded inside Settings so startup JS carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Row } from "./settings"
import { MachineIcon } from "./machine-icon"
import { subscribeCatalog, normalizeAddress, type MachineEntry, type MachineCatalog } from "./machines.mjs"
import { addLinkedPeers } from "./peer-auth.mjs"

type LinkRecord = { machineId: string; name: string; origin: string | null; state: string; created: number }
type LinkRequest = { id: string; machineId: string; name: string; origin: string | null; code: string; state: string; expires: number }
type PendingOutbound = { requestId: string; code: string; peerName: string; peerOrigin: string }

const p9 = () => (window as { p9?: { chat?: (action: string, body?: unknown) => Promise<{ status: number; body?: any }> } }).p9
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

export function YourMachines() {
  const [cat, setCat] = React.useState<MachineCatalog | null>(null)
  const [list, setList] = React.useState<MachineEntry[]>([])
  const [busy, setBusy] = React.useState<Record<string, boolean>>({})
  const [note, setNote] = React.useState("")
  const [links, setLinks] = React.useState<LinkRecord[]>([])
  const [requests, setRequests] = React.useState<LinkRequest[]>([])
  const [peerUrl, setPeerUrl] = React.useState("")
  const [linking, setLinking] = React.useState(false)
  const [outbound, setOutbound] = React.useState<PendingOutbound | null>(null)
  const isDesktop = Boolean(p9()?.chat)

  React.useEffect(() => {
    let unsubList: (() => void) | null = null
    const unsubCat = subscribeCatalog((next: MachineCatalog | null) => {
      unsubList?.()
      unsubList = null
      setCat(next)
      if (next) {
        setList(next.list())
        unsubList = next.subscribe((items: MachineEntry[]) => setList(items))
      } else {
        setList([])
      }
    })
    return () => { unsubList?.(); unsubCat() }
  }, [])

  const catRef = React.useRef<MachineCatalog | null>(null)
  catRef.current = cat
  const lastLinkIds = React.useRef<string[]>([])
  const loadLinks = React.useCallback(() => {
    const chat = p9()?.chat
    if (!chat) return
    chat("machineLink", {}).then((r) => {
      if (r?.status !== 200 || !r.body) return
      const next: LinkRecord[] = Array.isArray(r.body.links) ? r.body.links : []
      setLinks(next)
      // A link approved here, or one whose address changed, shows up without a restart; one ended on either side goes.
      addLinkedPeers(catRef.current, next, lastLinkIds.current)
      lastLinkIds.current = next.map((l) => l.machineId)
      setRequests(Array.isArray(r.body.requests) ? r.body.requests : [])
    }).catch(() => {})
  }, [])

  React.useEffect(() => {
    if (!isDesktop) return
    loadLinks()
    const timer = setInterval(loadLinks, 5000)
    return () => clearInterval(timer)
  }, [isDesktop, loadLinks])

  // Poll the peer's approval while an outbound 6-digit link code is waiting.
  React.useEffect(() => {
    if (!outbound || !isDesktop) return
    let dead = false
    const check = async () => {
      const r = await p9()?.chat?.("machineLink", { complete: outbound.requestId }).catch(() => null)
      if (dead || !r) return
      if (r.status === 200 && r.body?.link) {
        const link = r.body.link as LinkRecord
        setOutbound(null)
        setPeerUrl("")
        setNote("")
        if (cat && link.origin) cat.addMachine({ id: link.machineId, address: link.origin, name: link.name })
        loadLinks()
      } else if (r.status === 404) {
        setOutbound(null)
        setNote("Link request expired or was refused. Start a new request to try again.")
      } else if (r.status === 409) {
        setOutbound(null)
        setNote(`${outbound.peerName} is already linked to this machine.`)
      }
    }
    const timer = setInterval(() => void check(), 2000)
    return () => { dead = true; clearInterval(timer) }
  }, [outbound, isDesktop, cat, loadLinks])

  if (!cat || (!list.length && !isDesktop)) return null

  const linkedIds = new Set(links.map((l) => l.machineId))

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
    if (isDesktop && linkedIds.has(m.id)) {
      if (!confirm(`Unlink ${m.name}? Both machines stop sharing sessions and devices immediately.`)) return
      setBusy((b) => ({ ...b, [m.id]: true }))
      setNote("")
      const r = await p9()?.chat?.("machineLink", { unlink: m.id }).catch(() => null)
      setBusy((b) => ({ ...b, [m.id]: false }))
      if (r?.status !== 200) { setNote(`Could not unlink ${m.name}. Try again in a moment.`); return }
      cat.removeMachine(m.id)
      loadLinks()
      if (r.body?.peerNotified === false) setNote(`Unlinked ${m.name} here, but it could not be reached. Unlink this machine on ${m.name} too once it is back online.`)
      return
    }
    cat.removeMachine(m.id)
  }

  const startLink = async (e: React.SyntheticEvent) => {
    e.preventDefault()
    const clean = normalizeAddress(peerUrl)
    if (!clean) { setNote("Enter the other machine's https address (for example https://machine.tailnet.ts.net)."); return }
    setLinking(true)
    setNote("")
    const r = await p9()?.chat?.("machineLink", { origin: clean }).catch(() => null)
    setLinking(false)
    if (r?.status === 201 && r.body?.requestId && r.body?.code) {
      setOutbound({ requestId: r.body.requestId, code: r.body.code, peerName: r.body.peerName || clean, peerOrigin: clean })
    } else {
      const refused: Record<string, string> = {
        "already-linked": `${clean} is already linked to this machine.`,
        "self-link": `${clean} is this machine.`,
        "too-many-pending": "Too many link requests are waiting. Approve or refuse them, or try again in 10 minutes.",
        "rate-limited": `${clean} has had too many link requests. Try again in 5 minutes.`,
        "invalid-origin": "Enter the other machine's https address (for example https://machine.tailnet.ts.net).",
      }
      setNote(refused[r?.body?.error] ?? `Could not reach ${clean} (${r?.body?.error || "no answer"}). Make sure P9 remote access is on there.`)
    }
  }

  const answerRequest = async (req: LinkRequest, approve: boolean) => {
    setNote("")
    const chat = p9()?.chat
    if (!chat) return
    const r = await (approve
      ? chat("machineLink", { approve: req.id })
      : chat("machineLink", { refuse: req.id })).catch(() => null)
    if (r?.status !== 200) setNote(`Could not ${approve ? "approve" : "refuse"} ${req.name}; it may have expired.`)
    loadLinks()
  }

  return (
    <div data-slot="settings-machines" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Your machines</span>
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
          <Row key={m.id} title={m.name} note={m.local ? "This computer" : m.address}>
            <div data-slot="machine-row" data-machine={m.id} data-status={m.status} className="flex flex-wrap items-center gap-3">
              <MachineIcon icon={m.icon} kind={m.kind} className="size-4" />
              <span data-slot="machine-status" className={"text-xs font-medium " + statusClass}>{statusText}</span>
              {m.status === "connected" && (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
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
              {!m.local && (
                <Button variant="ghost" size="sm" disabled={!!busy[m.id]} aria-label={(linked ? "Unlink machine " : "Remove machine ") + m.name} onClick={() => void removeOrUnlink(m)}>
                  {linked ? "Unlink" : "Remove"}
                </Button>
              )}
            </div>
          </Row>
        )
      })}
      {isDesktop && requests.length > 0 && (
        <div data-slot="machine-link-requests" className="flex flex-col py-2">
          <p className="pb-1 text-xs font-medium">Waiting to link</p>
          {requests.map((req) => (
            <Row key={req.id} title={req.name} note={(req.state === "approved" ? `Approved · waiting for ${req.name} to finish, until ${at(req.expires)}` : `Code ${req.code} · asks until ${at(req.expires)}. Approve only if ${req.name} shows this code.`) + (req.origin ? ` It says it is at ${req.origin}.` : "")}>
              {req.state === "pending" && <Button size="sm" aria-label={"Approve machine " + req.name} onClick={() => void answerRequest(req, true)}>Approve</Button>}
              <Button variant="outline" size="sm" aria-label={"Refuse machine " + req.name} onClick={() => void answerRequest(req, false)}>Refuse</Button>
            </Row>
          ))}
        </div>
      )}
      {isDesktop && outbound && (
        <div data-slot="machine-link-code" className="flex items-center justify-between gap-3 py-2 text-xs">
          <span>Approve code <strong className="font-mono text-sm">{outbound.code}</strong> on {outbound.peerName} (Settings → Remote Connect → Your machines).</span>
          <Button variant="ghost" size="sm" onClick={() => { setNote(`Cancelled here. If ${outbound.peerName} still shows the request, refuse it there.`); setOutbound(null) }}>Cancel</Button>
        </div>
      )}
      {isDesktop && (
        <form className="flex items-center gap-2 py-2" onSubmit={(e) => void startLink(e)}>
          <Input value={peerUrl} onChange={(e) => setPeerUrl(e.currentTarget.value)} placeholder="https://machine.tailnet.ts.net" aria-label="Machine address to link" maxLength={256} autoComplete="off" spellCheck={false} className="flex-1" />
          <Button type="submit" disabled={linking}>{linking ? "Linking…" : "Link machine"}</Button>
        </form>
      )}
      {note && <p role="alert" className="py-1.5 text-xs text-destructive">{note}</p>}
    </div>
  )
}
