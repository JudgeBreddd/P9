// Settings > Git on /next (the old screen's git-write.mjs gitGroup): who writes a commit message or a PR's title and body
// when Write it is pressed, and in what style. The daemon keeps it (chat.mjs gitWriter), one choice for all of P9; a
// change sends only what it changes (who writes it, or the style) and shows what P9 answers. Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Textarea } from "@/components/ui/textarea"
import { Pick, Row } from "./settings"
import { useOwnRunners } from "./own-runners"
import { ownCall, ownChat } from "./phone-chat.mjs"
import { GIT_WRITER } from "../git-write.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { runnerChoices, profileModel } from "../helpers.mjs"

type Writer = { provider: string | null; model: string | null; effort: string | null; style: string }

export default function GitPage() {
  const { agents, profiles: read } = useOwnRunners(), profiles = read ?? []
  const [g, setG] = React.useState<Writer | null>(null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => { ownCall("gitWriter").then((r: any) => { if (r?.status === 200) setG(r.body) }, () => {}) }, [])
  if (!ownChat()) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  const nameOf = (a: string) => agents.find((x) => x.id === a)?.name ?? profiles.find((p) => "profile:" + p.id === a)?.name ?? a
  const send = async (patch: Partial<Writer>) => {
    setBusy(true)
    const r = await ownCall("gitWriter", patch).catch(() => null)
    setBusy(false)
    if (r?.status === 200) { setG(r.body); setNote("") } else setNote(GIT_WRITER.notSaved)
  }
  // The agent, model and effort go together: a model picked here is never put on an agent picked on another device.
  const who = (patch: Partial<Writer>) => send({ provider: g!.provider, model: g!.model, effort: g!.effort, ...patch })
  const w = { agent: g?.provider ?? "", model: g?.model ?? "", effort: g?.effort ?? "" }
  const { a, models, efforts, empty } = runnerChoices({ profiles, lastModels, lastPickers, pickerKind }, w) as { a: string; models: [string, string][]; efforts: [string, string][]; empty: boolean }
  const off = !g || busy
  return (
    <div data-slot="settings-git" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={GIT_WRITER.info}>Git</span>
      <p className="py-2 text-xs text-muted-foreground">{GIT_WRITER.what}</p>
      {!g && <p className="py-2 text-xs text-muted-foreground">Reading from P9…</p>}
      <Row title="Who writes it" note={empty ? GIT_WRITER.empty(nameOf(a)) : g?.provider ? GIT_WRITER.every(nameOf(g.provider)) : GIT_WRITER.ownNote}>
        <Pick label="Git writer agent" value={w.agent} off={off}
          choices={[["", GIT_WRITER.own], ...agents.map((x) => [x.id, x.name] as [string, string]), ...profiles.map((p) => ["profile:" + p.id, p.name] as [string, string])]}
          change={(agent) => who({ provider: agent || null, model: agent ? profileModel({ profiles }, agent) || null : null, effort: null })} />
        {w.agent && <Pick label="Git writer model" value={w.model} choices={models} off={off} change={(model) => who({ model: model || null })} />}
        {w.agent && <Pick label="Git writer effort" value={w.effort} choices={efforts} off={off} change={(effort) => who({ effort: effort || null })} />}
      </Row>
      <label className="flex flex-col gap-1.5 py-2">
        <span className="text-sm font-medium">How to write it</span>
        <span className="text-xs text-muted-foreground">{GIT_WRITER.style}</span>
        {/* Saved on leaving the box, as the old screen; a refusal keeps the words typed so they can be tried again.
            A style saved on another device, read with any answer, draws the box anew. */}
        <Textarea key={g ? "read " + g.style : "reading"} aria-label="How to write it" rows={3} maxLength={2000} disabled={!g} defaultValue={g?.style ?? ""}
          onBlur={(e) => { if (g && e.target.value !== g.style) send({ style: e.target.value }) }} />
      </label>
      {note && <p role="alert" className="py-2 text-xs text-destructive">{note}</p>}
    </div>
  )
}
