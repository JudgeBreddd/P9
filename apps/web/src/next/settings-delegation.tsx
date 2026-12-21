// Settings > General's Delegation and Sprints groups, a lazy chunk so /next's startup carries none of it.
// The old screen's Delegation group: who may start workers, how many, and each worker's
// provider, model and effort. The daemon keeps it (GET and POST /delegation, a phone's straight to them); each change sends
// the whole setting back and shows what P9 answers. A worker's models and efforts are the ones its agent's chats have reported.
import * as React from "react"
import { Pick, Row, onPhone, type Runners } from "./settings"
import { DELEGATION, SPRINTS } from "../delegation.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { runnerChoices, profileModel } from "../helpers.mjs"
import { phoneRequest } from "./phone-chat.mjs"

const p9 = () => (window as any).p9
type Worker = { agent: string; model: string; effort: string }
type Deleg = { start: string; max: number; workers: Worker[] }
const delegation = (next?: Deleg): Promise<any> => (p9() ? p9().chat("delegation", next ?? {}) : phoneRequest(next ? "POST" : "GET", "/delegation", next))
export default function Delegation({ runners }: { runners: () => Runners }) {
  const [d, setD] = React.useState<Deleg | null>(null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const here = !!p9()?.chat || onPhone()
  React.useEffect(() => { if (here) delegation().then((r) => { if (r?.status === 200) setD(r.body) }, () => {}) }, [here])
  if (!here) return null
  const { agents, profiles } = runners()
  const nameOf = (a: string) => agents.find((x) => x.id === a)?.name ?? a
  // A worker whose provider just changed starts with no model or effort (a profile: its first model): the old ones were the other agent's.
  const send = async (next: Deleg) => {
    setBusy(true)
    const r = await delegation(next).catch(() => null)
    setBusy(false)
    if (r?.status === 200) { setD(r.body); setNote("") } else setNote(DELEGATION.notSaved)
  }
  // No Workers per chat (the front chat, CAPCOM-PLAN phase 3): the rows set so far and one empty row to set next, up to 20. A row
  // left empty is The parent chat's, as every row past the ones saved, so trailing empty rows are not saved.
  const blank = { agent: "", model: "", effort: "" }
  const setRows = (ws: Worker[]) => { let n = ws.length; while (n && !ws[n - 1].agent) n -= 1; return ws.slice(0, n) }
  const shown = d ? (setRows(d.workers).length < 20 ? [...setRows(d.workers), blank] : setRows(d.workers)) : []
  const change = (patch: Partial<Deleg>) => {
    const next = { ...d!, ...patch }, workers = setRows(next.workers)
    send({ ...next, max: Math.max(1, workers.length), workers })
  }
  const setWorker = (i: number, w: Partial<Worker>) => change({ workers: shown.map((x, k) => (k === i ? { ...x, ...w } : x)) })
  const off = !d || busy
  return (
    <div data-slot="settings-delegation" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={DELEGATION.info}>Delegation</span>
      <p className="py-2 text-xs text-muted-foreground">{DELEGATION.what}</p>
      <Row title="Who may start workers" note={DELEGATION.who}>
        <Pick label="Who may start workers" value={d?.start ?? "ask"} choices={DELEGATION.starts as [string, string][]} off={off} change={(start) => change({ start })} />
      </Row>
      <p className="py-2 text-xs text-muted-foreground">{DELEGATION.rows}</p>
      {!d && <p className="py-2 text-xs text-muted-foreground">Reading from P9…</p>}
      {shown.map((w, i) => {
        const { a, models, efforts, empty } = runnerChoices({ profiles, lastModels, lastPickers, pickerKind }, w) as { a: string; models: [string, string][]; efforts: [string, string][]; empty: boolean }
        const label = `Worker ${i + 1}`
        return (
          <Row key={i} title={label} note={empty ? DELEGATION.empty(nameOf(a)) : undefined}>
            <Pick label={label + " agent"} value={w.agent} off={off}
              choices={[["", "The parent chat's"], ...agents.map((x) => [x.id, x.name] as [string, string]), ...profiles.map((p) => ["profile:" + p.id, p.name] as [string, string])]}
              change={(agent) => setWorker(i, { agent, model: profileModel({ profiles }, agent), effort: "" })} />
            {w.agent && <Pick label={label + " model"} value={w.model} choices={models} off={off} change={(model) => setWorker(i, { model })} />}
            {w.agent && <Pick label={label + " effort"} value={w.effort} choices={efforts} off={off} change={(effort) => setWorker(i, { effort })} />}
          </Row>
        )
      })}
      {d && <p className="py-2 text-xs text-muted-foreground">{DELEGATION.roles}</p>}
      {note && <p role="alert" className="py-2 text-xs text-destructive">{note}</p>}
    </div>
  )
}
export function Sprints() {
  if (!p9()?.chat) return null
  return (
    <div data-slot="settings-sprints" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={SPRINTS.info}>Sprints</span>
      <p className="py-2 text-xs text-muted-foreground">{SPRINTS.intro}</p>
      {SPRINTS.rows.map(([t, n]) => <Row key={t} title={t} note={n}>{null}</Row>)}
    </div>
  )
}
