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
import { runnerChoices, profileModel } from "../helpers-later.mjs"

type Writer = { provider: string | null; model: string | null; effort: string | null; style: string }

// The words the pull request view marks as personal (github-marks.tsx), beside the kinds it knows. Not there on an older P9.
function PersonalWords() {
  const [saved, setSaved] = React.useState<string | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => { ownCall("prWords").then((r: any) => { if (r?.status === 200) setSaved(r.body.words); else if (r?.status !== 404) setNote("Your words could not be read. Close Settings and open it again.") }, () => {}) }, [])
  const typed = React.useRef<string | null>(null) // not sent yet
  const save = async () => {
    const words = typed.current; typed.current = null
    if (words === null || words === saved) return
    const r = await ownCall("prWords", { words }).catch(() => null)
    if (r?.status === 200) { setSaved(words); setNote("") } else { typed.current ??= words; setNote(GIT_WRITER.notSaved) } // kept, so leaving the box again tries again
  }
  // Settings closed with the cursor still in the box: that is leaving it too.
  const leave = React.useRef(save); leave.current = save
  React.useEffect(() => () => void leave.current(), [])
  if (saved === null) return note ? <p role="alert" className="py-2 text-xs text-destructive">{note}</p> : null
  return <label className="flex flex-col gap-1.5 py-2">
    <span className="text-sm font-medium">Words to mark in pull requests</span>
    <span className="text-xs text-muted-foreground">One a line: names, a street, a machine’s name. Whole words of two characters or more. A pull request’s view marks them in amber, with home folders, email addresses, private network addresses, phone numbers and keys. They stay on this machine: no agent and nothing on GitHub gets them.</span>
    <Textarea aria-label="Words to mark in pull requests" rows={3} maxLength={5000} defaultValue={saved} onChange={(e) => { typed.current = e.target.value }} onBlur={() => void save()} />
    {note && <span role="alert" className="text-xs text-destructive">{note}</span>}
  </label>
}

export default function GitPage() {
  const { agents, profiles: read } = useOwnRunners(), profiles = read ?? []
  const [g, setG] = React.useState<Writer | null>(null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  // How to write it: `said` is the style last sent or read. An answer replaces the box's words only while they are still
  // those, so words typed while a save is out stay, and only the newest request's answer may.
  const box = React.useRef<HTMLTextAreaElement>(null), said = React.useRef<string | null>(""), asked = React.useRef(0)
  const take = (b: Writer, n: number) => {
    setG(b)
    if (n !== asked.current) return
    if (box.current && box.current.value === said.current) box.current.value = b.style
    said.current = b.style
  }
  React.useEffect(() => { ownCall("gitWriter").then((r: any) => { if (r?.status === 200) take(r.body, 0) }, () => {}) }, [])
  if (!ownChat()) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  const nameOf = (a: string) => agents.find((x) => x.id === a)?.name ?? profiles.find((p) => "profile:" + p.id === a)?.name ?? a
  const send = async (patch: Partial<Writer>) => {
    const n = ++asked.current
    if (patch.style !== undefined) said.current = patch.style
    setBusy(true)
    const r = await ownCall("gitWriter", patch).catch(() => null)
    setBusy(false)
    if (r?.status === 200) { take(r.body, n); setNote("") }
    else { setNote(GIT_WRITER.notSaved); if (patch.style !== undefined) said.current = null } // not kept: leaving the box sends it again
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
            A style saved on another device, read with any answer, shows here too. */}
        <Textarea ref={box} aria-label="How to write it" rows={3} maxLength={2000} disabled={!g} defaultValue=""
          onBlur={(e) => { if (g && e.target.value !== said.current) send({ style: e.target.value }) }} />
      </label>
      {note && <p role="alert" className="py-2 text-xs text-destructive">{note}</p>}
      <PersonalWords />
    </div>
  )
}
