// Settings > Chat Focus on /next: the old screen's Notices and Chats groups (settings-view.mjs noticesGroup, archiveGroup).
// Both are the daemon's settings (GET and POST /notices, /auto-archive, /idle-stop); each change shows what P9 answers.
// Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Pick, Row } from "./settings"
import { NOTICES, CHATS, hoursText, minutesText } from "../delegation.mjs"

const p9 = () => (window as any).p9
const Heading = ({ title, info }: { title: string; info: string }) => <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={info}>{title}</span>
const Note = ({ children, alert }: { children: React.ReactNode; alert?: boolean }) =>
  <p role={alert ? "alert" : undefined} className={"py-2 text-xs " + (alert ? "text-destructive" : "text-muted-foreground")}>{children}</p>

type Kinds = Record<string, string>
function Notices() {
  const [notices, setNotices] = React.useState<Kinds | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [note, setNote] = React.useState("")
  // A pick still saving is shown over P9's map until its own answer (by write number, not value), so an earlier answer
  // never undoes it; saves go one after another, since each answer is the whole map.
  const [want, setWant] = React.useState<Record<string, [string, number]>>({})
  const seq = React.useRef(0), saves = React.useRef(Promise.resolve()), read = React.useRef(0)
  const ask = React.useCallback(() => {
    // ponytail: 10 s with no answer counts as failed (the old screen's rule); a slower read that lands later still fills the rows.
    const n = ++read.current, fail = () => { if (n === read.current) setFailed(true) }
    setFailed(false)
    const late = setTimeout(fail, 10000)
    p9().chat("notices", {}).then((r: any) => {
      clearTimeout(late)
      if (r?.status !== 200 || !r.body) return fail()
      setNotices((now) => now ?? r.body); setFailed(false)
    }, () => { clearTimeout(late); fail() })
  }, [])
  React.useEffect(ask, [ask])
  const change = (k: string, v: string) => {
    const n = ++seq.current
    setWant((w) => ({ ...w, [k]: [v, n] })); setNote("")
    saves.current = saves.current.then(async () => {
      const r = await p9().chat("notices", { set: { [k]: v } }).catch(() => null)
      setWant((w) => { if (w[k]?.[1] !== n) return w; const { [k]: _, ...rest } = w; return rest })
      if (r?.status === 200) setNotices(r.body); else setNote(NOTICES.notSaved)
    })
  }
  const shown: Kinds = { ...notices, ...Object.fromEntries(Object.entries(want).map(([k, [v]]) => [k, v])) }
  return (
    <div data-slot="settings-notices" className="flex flex-col divide-y divide-border">
      <Heading title="Notices" info={NOTICES.info} />
      <Note>{NOTICES.what}</Note>
      {(NOTICES.rows as [string, string, string][]).map(([k, label, what]) => (
        <Row key={k} title={label} note={what}>
          <Pick label={label} value={shown[k] ?? ""} choices={NOTICES.kinds as [string, string][]} off={!notices} change={(v) => change(k, v)} />
        </Row>
      ))}
      {!notices && (failed
        ? <p className="flex items-center gap-2 py-2 text-xs text-muted-foreground">{NOTICES.failed}<Button variant="outline" size="sm" onClick={ask}>Try again</Button></p>
        : <Note>Reading from P9…</Note>)}
      {note && <Note alert>{note}</Note>}
    </div>
  )
}

type Archive = { hours: number; choices: number[]; archived?: number }
type Idle = { minutes: number; choices: number[]; stopped?: number }
function Chats() {
  const [archive, setArchive] = React.useState<Archive | null>(null)
  const [none, setNone] = React.useState("") // "none": this P9 has no such route; "failed": no answer
  const [archiveNote, setArchiveNote] = React.useState("")
  const [idle, setIdle] = React.useState<Idle | null>(null)
  const [idleNote, setIdleNote] = React.useState("")
  // Read once per opening of Settings: a P9 without the routes, or one that failed, is not asked again in a loop.
  React.useEffect(() => {
    p9().chat("autoArchive", {}).then((r: any) => { if (r?.status === 200) setArchive(r.body); else setNone(r?.status === 404 ? "none" : "failed") }, () => setNone("failed"))
    p9().chat("idleStop", {}).then((r: any) => { if (r?.status === 200) setIdle(r.body); else setIdleNote(r?.status === 404 ? CHATS.idleNone : CHATS.idleFailed) }, () => setIdleNote(CHATS.idleFailed))
  }, [])
  const hours = async (h: number) => {
    const r = await p9().chat("autoArchive", { hours: h }).catch(() => null)
    if (r?.status === 200) { setArchive(r.body); setArchiveNote(r.body.archived ? CHATS.archived(r.body.archived, r.body.hours) : "") } else setArchiveNote(CHATS.notSaved)
  }
  const minutes = async (m: number) => {
    const r = await p9().chat("idleStop", { minutes: m }).catch(() => null)
    if (r?.status === 200) { setIdle(r.body); setIdleNote(r.body.stopped ? CHATS.stopped(r.body.stopped) : "") } else setIdleNote(CHATS.notSaved)
  }
  return (
    <div data-slot="settings-chats" className="flex flex-col divide-y divide-border">
      <Heading title="Chats" info={CHATS.info} />
      <Row title="Archive unused chats after" note={CHATS.archive}>
        <Pick label="Archive unused chats after" value={String(archive?.hours ?? 0)} off={!archive}
          choices={(archive?.choices ?? [0]).map((h) => [String(h), hoursText(h)] as [string, string])} change={(v) => hours(Number(v))} />
      </Row>
      <Row title="Stop idle chats after" note={CHATS.idle}>
        <Pick label="Stop idle chats after" value={String(idle?.minutes ?? 61)} off={!idle}
          choices={(idle?.choices ?? [61]).map((m) => [String(m), minutesText(m)] as [string, string])} change={(v) => minutes(Number(v))} />
      </Row>
      {!archive && <Note>{none === "none" ? CHATS.none : none ? CHATS.failed : "Reading from P9…"}</Note>}
      {archiveNote && <Note alert={archiveNote === CHATS.notSaved}>{archiveNote}</Note>}
      {idleNote && <Note alert={idleNote === CHATS.notSaved}>{idleNote}</Note>}
    </div>
  )
}

export default function ChatFocusPage() {
  if (!p9()?.chat) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><Chats /><Notices /></div>
}
