// Settings > Your machines: shows every machine on this client with its mono icon, status, version check and Hold switch.
// Lazy-loaded inside Settings so startup JS carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Row } from "./settings"
import { MachineIcon } from "./machine-icon"
import { subscribeCatalog, type MachineEntry, type MachineCatalog } from "./machines.mjs"

export function YourMachines() {
  const [cat, setCat] = React.useState<MachineCatalog | null>(null)
  const [list, setList] = React.useState<MachineEntry[]>([])
  const [busy, setBusy] = React.useState<Record<string, boolean>>({})
  const [note, setNote] = React.useState("")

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

  if (!cat || !list.length) return null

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
                <Button variant="ghost" size="sm" aria-label={"Remove machine " + m.name} onClick={() => cat.removeMachine(m.id)}>Remove</Button>
              )}
            </div>
          </Row>
        )
      })}
      {note && <p role="alert" className="py-1.5 text-xs text-destructive">{note}</p>}
    </div>
  )
}
