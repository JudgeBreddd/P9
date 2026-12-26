// Settings > Chat Focus on /next: the old screen's Notices and Chats groups.
// Both are the daemon's settings (GET and POST /notices, /auto-archive, /idle-stop, /asks, /front); each change shows what P9 answers.
// Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { Box, Pick, Row } from "./settings"
import { NOTICES, CHATS, DELEGATION, hoursText, minutesText } from "../delegation.mjs"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { modes, LOOSE } from "../helpers.mjs"
import { defaultMode } from "../security.mjs"
import { ownCall, ownChat } from "./phone-chat.mjs"
import { lastModels, lastPickers, listDef, pickerKind } from "../model-lists.mjs"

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
    ownCall("notices", {}).then((r: any) => {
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
      const r = await ownCall("notices", { set: { [k]: v } }).catch(() => null)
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

// under it, whether a long chat waiting on one has its cache kept warm (the daemon leaves warm out while it is on).
const WARM = {
  title: "Keep long chats warm while they wait on you",
  note: "Claude chats only. About once an hour, for up to 8 hours, P9 sends a waiting chat a tiny message so your answer doesn't cost a full re-read. Each one is a small turn on your usage.",
}
const asksCall = (body?: { on?: boolean; warm?: boolean }): Promise<any> => ownCall(body ? "asksSetting" : "asks", body ?? {})
function Asks() {
  const [asks, setAsks] = React.useState<boolean | null>(null)
  const [warm, setWarm] = React.useState(true)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    asksCall().then((r: any) => { if (r?.status === 200) { setAsks(r.body.on === true); setWarm(r.body.warm !== false) } else setNote(r?.status === 404 ? CHATS.asksNone : CHATS.asksFailed) }, () => setNote(CHATS.asksFailed))
  }, [])
  const asking = async (on: boolean) => {
    const r = await asksCall({ on }).catch(() => null)
    if (r?.status === 200) { setAsks(r.body.on); setNote(""); dispatchEvent(new Event("p9:asks")) } else setNote(CHATS.notSaved)
  }
  const warming = async (on: boolean) => {
    const r = await asksCall({ warm: on }).catch(() => null)
    if (r?.status === 200) { setWarm(r.body.warm); setNote("") } else setNote(CHATS.notSaved)
  }
  return <>
    <Box title="Agents can ask without stopping" note={CHATS.asks} on={asks === true} busy={asks === null} change={asking} />
    <div className={asks ? undefined : "opacity-50"}>
      <Box title={WARM.title} note={WARM.note} on={warm} busy={!asks} change={warming} />
    </div>
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// A PR's news wakes its chat (server pr-wake.mjs). Its words stay in this chunk: delegation.mjs loads at startup.
const WAKE = {
  title: 'Wake a chat when its PR has news',
  note: 'News is checks finishing, a merge conflict, or a review or comment from someone with write access. P9 then sends the chat a message and it carries on, idle or stopped for sitting idle. Each wake is a turn on your usage, and costs more when the chat has been quiet for over an hour. At most 6 a day for one pull request without a message from you. A chat\'s menu turns it off for that chat.',
  none: 'Wake on PR news: the P9 this window is on does not have it yet.',
  failed: 'Wake on PR news: P9 did not answer. Open Settings again to retry.',
}
const wakeCall = (on?: boolean): Promise<any> => ownCall("prWake", on === undefined ? {} : { on })
function PrWake() {
  const [on, setOn] = React.useState<boolean | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    wakeCall().then((r: any) => { if (r?.status === 200) setOn(r.body.on === true); else setNote(r?.status === 404 ? WAKE.none : WAKE.failed) }, () => setNote(WAKE.failed))
  }, [])
  const change = async (want: boolean) => {
    const r = await wakeCall(want).catch(() => null)
    if (r?.status === 200) { setOn(r.body.on); setNote("") } else setNote(CHATS.notSaved)
  }
  return <>
    <Box title={WAKE.title} note={WAKE.note} on={on === true} busy={on === null} change={change} />
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// The agent's guess at the next message in the empty box. codex: Codex's own switch, hidden on a P9 without it.
type Guesses = { on: boolean; codex?: boolean }
const guessCall = (body: Partial<Guesses> = {}): Promise<any> => ownCall("nextMessage", body)
function NextMessage() {
  const [set, setSet] = React.useState<Guesses | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    guessCall().then((r: any) => { if (r?.status === 200) setSet(r.body); else setNote(r?.status === 404 ? CHATS.guessNone : CHATS.guessFailed) }, () => setNote(CHATS.guessFailed))
  }, [])
  const change = async (want: Partial<Guesses>) => {
    const r = await guessCall(want).catch(() => null)
    if (r?.status === 200) { setSet(r.body); setNote(""); dispatchEvent(new Event("p9:next-message")) } else setNote(CHATS.notSaved)
  }
  return <>
    <Box title="Suggest my next message" note={CHATS.guess} on={set?.on === true} busy={set === null} change={(on) => change({ on })} />
    {typeof set?.codex === "boolean" && <Box title="Suggest my next message in Codex chats" note={CHATS.guessCodex} on={set.codex} busy={false} change={(codex) => change({ codex })} />}
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// Whether chats a usage limit stopped go on by themselves (the daemon's GET and POST /limit-resume).
const LIMIT = {
  note: "When a usage limit stops a chat, it carries on by itself after the limit resets. You can still resume or cancel each chat.",
  none: "Resume chats when usage resets: the P9 this window is on does not have it yet.",
  failed: "Resume chats when usage resets: P9 did not answer. Open Settings again to retry.",
}
const limitCall = (body: { on?: boolean } = {}): Promise<any> => ownCall("limitResume", body)
function LimitResume() {
  const [on, setOn] = React.useState<boolean | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    limitCall().then((r: any) => { if (r?.status === 200) setOn(r.body.on); else setNote(r?.status === 404 ? LIMIT.none : LIMIT.failed) }, () => setNote(LIMIT.failed))
  }, [])
  const change = async (want: boolean) => {
    const r = await limitCall({ on: want }).catch(() => null)
    if (r?.status === 200) { setOn(r.body.on); setNote("") } else setNote(CHATS.notSaved)
  }
  return <>
    <Box title="Resume chats when usage resets" note={LIMIT.note} on={on === true} busy={on === null} change={change} />
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// Who may start workers (the daemon's GET and POST /delegation). Worker rows are gone: a
// worker starts on what its parent names, else New chats start in.
const delegation = (start?: string): Promise<any> => ownCall("delegation", start ? { start } : {})
function Workers() {
  const [start, setStart] = React.useState<string | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => { delegation().then((r: any) => { if (r?.status === 200) setStart(r.body.start); else setNote(CHATS.failed) }, () => setNote(CHATS.failed)) }, [])
  const change = async (v: string) => {
    const r = await delegation(v).catch(() => null)
    if (r?.status === 200) { setStart(r.body.start); setNote("") } else setNote(CHATS.notSaved)
  }
  return <div data-slot="settings-workers" className="flex flex-col">
    <Row title="Who may start workers" note={DELEGATION.who}>
      <Pick label="Who may start workers" value={start ?? "ask"} choices={DELEGATION.starts as [string, string][]} off={start === null} change={change} />
    </Row>
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </div>
}

const FRONT = {
  // The front chat's switch (kept in this lazy chunk, off /next's startup budget): name is what P9 calls it (GET /front), so the words follow its one constant.
  front: (name: string) => `Shows the headset button beside New chat. It starts a ${name} chat: you talk to it, and it starts, briefs and finishes worker chats in any of your projects. One ${name} chat is open at a time. Off: no button, and P9 starts no ${name} chat.`,
  wake: (name: string) => `A chat that sat unused is stopped, and starting it again reads its whole conversation. On: ${name}'s message or question starts a stopped chat. Off: P9 asks you first, as it does for any other chat. A chat can always start one it started itself.`,
  none: 'The P9 this window is on does not have this switch yet.',
  failed: 'P9 did not answer. Open Settings again to retry.',
  // Its two system prompts, each editable (the most delicate part: the user may rewrite them freely).
  prompts: { front: (name: string) => `${name}'s prompt`, lane: () => 'Back lane prompt' } as Record<string, (name: string) => string>,
  reach: { front: (name: string) => `Reaches a ${name} chat at its next start.`, lane: () => 'Reaches the back lane at its next event.' } as Record<string, (name: string) => string>,
  changed: 'Differs from the shipped prompt.',
}
type Prompt = { text: string; shipped: string; changed: boolean }
// One prompt's button and its popover: the text to edit, Save, and Reset to the shipped one. bad: why a text can't be saved.
function PromptEdit({ kind, label, reach, prompt, save, max = 20000, bad, children }: { kind: string; label: string; reach: string; prompt: Prompt; save: (kind: string, text: string | null) => Promise<boolean>; max?: number; bad?: (text: string) => string; children?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false), [text, setText] = React.useState(prompt.text), [busy, setBusy] = React.useState(false)
  React.useEffect(() => { if (open) setText(prompt.text) }, [open, prompt.text])
  const go = async (t: string | null) => { setBusy(true); const ok = await save(kind, t); setBusy(false); if (ok) setOpen(false) }
  const wrong = bad?.(text)
  return (
    <Popover open={open} onOpenChange={(o) => { if (!busy) setOpen(o) }}>
      <PopoverTrigger render={<Button type="button" variant="outline" size="xs" data-slot="settings-front-prompt" data-prompt={kind} />}>
        {label}{prompt.changed && " (edited)"}
      </PopoverTrigger>
      {/* As tall as the screen at most: the text shrinks and scrolls, so the buttons always show. */}
      <PopoverContent align="start" data-slot="front-prompt-pop" className="max-h-(--available-height) w-[min(36rem,calc(100vw-2rem))] gap-2 overflow-y-auto p-2">
        <p className="text-xs text-muted-foreground">{reach}{prompt.changed && ' ' + FRONT.changed}</p>
        <Textarea rows={14} value={text} maxLength={max} aria-label={label} onChange={(e) => setText(e.target.value)} className="min-h-24 font-mono text-xs" />
        {wrong && <p role="alert" className="text-xs text-destructive">{wrong}</p>}
        {children}
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="ghost" size="xs" disabled={busy || (!prompt.changed && text === prompt.shipped)} data-slot="front-prompt-reset" onClick={() => go(null)}>Reset to default</Button>
          <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="button" size="xs" disabled={busy || !!wrong || !text.trim() || text === prompt.text} data-slot="front-prompt-save" onClick={() => go(text)}>Save</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
// The front chat's switch, beside Asks. Off until the user
// turns it on; a save tells the live store ('p9:front'), so the button shows or hides at once.
const frontCall = (body?: { on: boolean } | { wake: boolean } | { prompt: string; text: string | null }): Promise<any> => ownCall(body === undefined ? "front" : "frontSetting", body ?? {})
function Front() {
  const [front, setFront] = React.useState<{ on: boolean; wake?: boolean; name: string; prompts?: Record<string, Prompt> } | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    frontCall().then((r: any) => { if (r?.status === 200) setFront(r.body); else setNote(r?.status === 404 ? FRONT.none : FRONT.failed) }, () => setNote(FRONT.failed))
  }, [])
  const turn = async (change: { on: boolean } | { wake: boolean }) => {
    const r = await frontCall(change).catch(() => null)
    if (r?.status === 200) { setFront(r.body); setNote(""); dispatchEvent(new Event("p9:front")) } else setNote(CHATS.notSaved)
  }
  const savePrompt = async (prompt: string, text: string | null) => {
    const r = await frontCall({ prompt, text }).catch(() => null)
    if (r?.status === 200) { setFront(r.body); setNote(""); return true }
    setNote(CHATS.notSaved); return false
  }
  if (!front && !note) return null // its name comes from P9, so nothing is drawn before it answers
  return <>
    {front && <div data-slot="settings-front"><Box title={front.name} note={FRONT.front(front.name)} on={front.on} busy={false} change={(on) => turn({ on })} />
      {front.wake !== undefined && <Box title={`Let ${front.name} wake stopped chats`} note={FRONT.wake(front.name)} on={front.wake} busy={false} change={(wake) => turn({ wake })} />}
      {front.prompts && <div className="flex flex-wrap gap-1.5 px-3 pb-2">{Object.entries(front.prompts).map(([k, p]) => <PromptEdit key={k} kind={k} label={FRONT.prompts[k](front.name)} reach={FRONT.reach[k](front.name)} prompt={p} save={savePrompt} />)}</div>}
    </div>}
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// The notes file every chat's agent keeps (the daemon's GET and POST /chat-notes): its switch, and every line P9 adds for it.
const KEEP = {
  on: "Each chat's agent keeps one short file of what is true now: the goal, what is next, what you decided. After its context is compacted, or when a new agent takes over, it reads that file. P9 makes no AI call for it and writes nothing in your folders. Off: no new files and no reminders. Files already made stay, and a chat already told may go on with its own.",
  text: 'What every chat is told',
  reach: "Added to each chat's instructions. {file} stands for the chat's own notes file. An edit reaches a chat at its next start.",
  noFile: "This text can't be saved without {file}: the agent would not know which file is its own.",
  lines: 'P9 also sends these, each only when it is true:',
  none: 'Keep notes for every chat: the P9 this window is on does not have it yet.',
  failed: 'Keep notes for every chat: P9 did not answer. Open Settings again to retry.',
}
type Keep = Prompt & { on: boolean; lines: string[]; max: number }
const keepCall = (body: { on?: boolean; text?: string | null } = {}): Promise<any> => ownCall("chatNotes", body)
function KeepNotes() {
  const [keep, setKeep] = React.useState<Keep | null>(null), [note, setNote] = React.useState("")
  React.useEffect(() => {
    keepCall().then((r: any) => { if (r?.status === 200) setKeep(r.body); else setNote(r?.status === 404 ? KEEP.none : KEEP.failed) }, () => setNote(KEEP.failed))
  }, [])
  const change = async (body: { on?: boolean; text?: string | null }) => {
    const r = await keepCall(body).catch(() => null), ok = r?.status === 200
    if (ok) { setKeep(r.body); setNote("") } else setNote(CHATS.notSaved)
    return ok
  }
  return <div data-slot="settings-notes">
    <Box title="Keep notes for every chat" note={KEEP.on} on={keep?.on === true} busy={keep === null} change={(on) => change({ on })} />
    {keep?.on && <div className="px-3 pb-2">
      <PromptEdit kind="notes" label={KEEP.text} reach={KEEP.reach} prompt={keep} max={keep.max} save={(_, text) => change({ text })} bad={(text) => (text.includes("{file}") ? "" : KEEP.noFile)}>
        <div data-slot="notes-lines" className="text-xs text-muted-foreground">{KEEP.lines}<ul className="list-disc pl-4">{keep.lines.map((line) => <li key={line}>{line}</li>)}</ul></div>
      </PromptEdit>
    </div>}
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </div>
}

type Archive = { hours: number; choices: number[]; days?: number; dayChoices?: number[]; archived?: number }
type Idle = { minutes: number; choices: number[]; stopped?: number }
type Limit = { kind: string; percent: number; max: string | null; automatic: { percent: number; bytes: number }; choices: { percent: number; bytes: number }[] }
const limitText = (c: { percent: number; bytes: number }) => `${c.percent}% (${(c.bytes / 2 ** 30).toFixed(1)} GB)`
// The values the row offers. A limit P9 did not set shows as itself, and a percentage between two steps keeps its own line.
function limitChoices(l: Limit | null): [string, string][] {
  if (!l) return [["0", "Automatic"]]
  if (l.kind === "none") return [["0", "Not set"]]
  if (l.kind === "env" || l.kind === "other") return [["0", l.max === "infinity" || !l.max ? "No limit" : l.max]]
  const rows = l.choices.some((c) => c.percent === l.percent) || !l.percent ? l.choices
    : [...l.choices, { percent: l.percent, bytes: (l.automatic.bytes / l.automatic.percent) * l.percent }].sort((a, b) => a.percent - b.percent)
  return [["0", `Automatic: ${limitText(l.automatic)}`], ...rows.map((c) => [String(c.percent), limitText(c)] as [string, string])]
}
function Chats() {
  const [archive, setArchive] = React.useState<Archive | null>(null)
  const [none, setNone] = React.useState("") // "none": this P9 has no such route; "failed": no answer
  const [archiveNote, setArchiveNote] = React.useState("")
  const [idle, setIdle] = React.useState<Idle | null>(null)
  const [idleNote, setIdleNote] = React.useState("")
  const [limit, setLimit] = React.useState<Limit | null>(null)
  const [limitNote, setLimitNote] = React.useState("")
  // Read once per opening of Settings: a P9 without the routes, or one that failed, is not asked again in a loop.
  React.useEffect(() => {
    ownCall("autoArchive", {}).then((r: any) => { if (r?.status === 200) setArchive(r.body); else setNone(r?.status === 404 ? "none" : "failed") }, () => setNone("failed"))
    ownCall("idleStop", {}).then((r: any) => { if (r?.status === 200) setIdle(r.body); else setIdleNote(r?.status === 404 ? CHATS.idleNone : CHATS.idleFailed) }, () => setIdleNote(CHATS.idleFailed))
    ownCall("memoryLimit", {}).then((r: any) => { if (r?.status === 200) setLimit(r.body); else setLimitNote(r?.status === 404 ? CHATS.memoryNone : CHATS.memoryFailed) }, () => setLimitNote(CHATS.memoryFailed))
  }, [])
  const hours = async (h: number) => {
    const r = await ownCall("autoArchive", { hours: h }).catch(() => null)
    if (r?.status === 200) { setArchive(r.body); setArchiveNote(r.body.archived ? CHATS.archived(r.body.archived, r.body.hours) : "") } else setArchiveNote(CHATS.notSaved)
  }
  const days = async (d: number) => {
    const r = await ownCall("autoArchive", { days: d }).catch(() => null)
    if (r?.status === 200) { setArchive((a) => ({ ...a, ...r.body })); setArchiveNote("") } else setArchiveNote(CHATS.notSaved)
  }
  const minutes = async (m: number) => {
    const r = await ownCall("idleStop", { minutes: m }).catch(() => null)
    if (r?.status === 200) { setIdle(r.body); setIdleNote(r.body.stopped ? CHATS.stopped(r.body.stopped) : "") } else setIdleNote(CHATS.notSaved)
  }
  const memory = async (percent: number) => {
    const r = await ownCall("memoryLimit", { percent }).catch(() => null)
    if (r?.status === 200) { setLimit(r.body); setLimitNote("") } else setLimitNote((CHATS.memoryErrors as Record<string, string>)[r?.body?.error] ?? CHATS.notSaved)
  }
  const fixed = limit ? (CHATS.memoryKinds as Record<string, string>)[limit.kind] : ""
  return (
    <div data-slot="settings-chats" className="flex flex-col divide-y divide-border">
      <Heading title="Chats" info={CHATS.info} />
      <Row title="Archive unused chats after" note={CHATS.archive}>
        <Pick label="Archive unused chats after" value={String(archive?.hours ?? 0)} off={!archive}
          choices={(archive?.choices ?? [0]).map((h) => [String(h), hoursText(h)] as [string, string])} change={(v) => hours(Number(v))} />
      </Row>
      <Row title="Delete archived chats after" note={CHATS.deleteOld}>
        <Pick label="Delete archived chats after" value={String(archive?.days ?? 0)} off={!archive?.dayChoices}
          choices={(archive?.dayChoices ?? [0]).map((d) => [String(d), hoursText(d * 24)] as [string, string])} change={(v) => days(Number(v))} />
      </Row>
      <Row title="Stop idle chats after" note={CHATS.idle}>
        <Pick label="Stop idle chats after" value={String(idle?.minutes ?? 61)} off={!idle}
          choices={(idle?.choices ?? [61]).map((m) => [String(m), minutesText(m)] as [string, string])} change={(v) => minutes(Number(v))} />
      </Row>
      <PrWake />
      <Row title="Memory P9 may use" note={limit?.kind === "none" ? fixed : fixed ? `${CHATS.memory} ${fixed}` : CHATS.memory}>
        <Pick label="Memory P9 may use" value={String(limit && !fixed ? limit.percent : 0)} off={!limit || !!fixed}
          choices={limitChoices(limit)} change={(v) => memory(Number(v))} />
      </Row>
      <LimitResume />
      <NextMessage />
      <KeepNotes />
      <Asks />
      <Workers />
      <Front />
      {!archive && <Note>{none === "none" ? CHATS.none : none ? CHATS.failed : "Reading from P9…"}</Note>}
      {archiveNote && <Note alert={archiveNote === CHATS.notSaved}>{archiveNote}</Note>}
      {idleNote && <Note alert={idleNote === CHATS.notSaved}>{idleNote}</Note>}
      {limitNote && <Note alert={limitNote !== CHATS.memoryNone && limitNote !== CHATS.memoryFailed}>{limitNote}</Note>}
    </div>
  )
}

// New chats start in: the old screen's rows. The mode is this device's (p9-mode-default:, read by startMode, and set by
// Unrestricted mode too) and a pick is also sent to the daemon, which a worker started under Unrestricted starts in; where
// the daemon keeps another one, picked on another device, or none, the row says so and can put this device's in its place;
// the model and effort are the daemon's (newChatDefaults), which the live store reads at each New chat.
type Opt = { value: string; name: string }
type Starts = Record<string, { model?: string; effort?: string; mode?: string }> & { rev?: number }
// One save out at a time, in the order picked: the daemon could apply two sent at once in the other order.
// Module scope, so closing and reopening Settings keeps one queue; it never stays rejected.
let startsQueue: Promise<unknown> = Promise.resolve()
function StartsIn() {
  const [starts, setStarts] = React.useState<Starts | null>(null)
  const [mode, setMode] = React.useState<Record<string, string>>(() => Object.fromEntries(Object.keys(modes).map((a) => [a, defaultMode(a) || ""])))
  const [ask, setAsk] = React.useState<{ a: string; m: string } | null>(null)
  const [note, setNote] = React.useState("")
  const [saving, setSaving] = React.useState<string | null>(null) // the agent whose mode is on its way to the daemon
  // Each agent by the catalog's name (its short name first); read here, so the startup bundle carries none of it.
  const [agentsById, setAgentsById] = React.useState<Record<string, { name: string; auto?: string; effortDefaultFrom?: string }>>({})
  React.useEffect(() => { ownCall("agents", {}).then((r: any) => { if (Array.isArray(r?.body?.agents)) setAgentsById(Object.fromEntries(r.body.agents.map((a: any) => [a.id, { name: a.short || a.name || a.id, auto: a.auto, effortDefaultFrom: a.effortDefaultFrom }]))) }, () => {}) }, [])
  // The daemon counts up rev with each save it applies: the highest answer is what it kept, whatever order they arrive in.
  const rev = React.useRef(-1)
  // What the daemon kept goes to the open chats' menus too ("(Default)" on what a new chat starts on).
  const take = (b: Starts) => { if (Number.isSafeInteger(b?.rev) ? b.rev! >= rev.current : true) { rev.current = b.rev ?? rev.current; setStarts(b); window.dispatchEvent(new CustomEvent("p9-new-chat-defaults", { detail: b })) } }
  // Read behind any save still out from before Settings was closed, so it shows what that save kept.
  React.useEffect(() => { startsQueue = startsQueue.then(() => ownCall("newChatDefaults", {})).then((r: any) => { if (r?.status === 200 && r.body) take(r.body) }).catch(() => {}) }, [])
  const save = (a: string, kind: string, v: string) => {
    setNote("")
    const run = startsQueue.then(async () => {
      const r = await ownCall("newChatDefaults", { set: { [a]: { [kind]: v } } }).catch(() => null)
      if (r?.status === 200 && r.body) take(r.body); else setNote(CHATS.notSaved)
    })
    startsQueue = run.catch(() => {})
    return run
  }
  const setStart = (a: string, m: string) => {
    m ? localStorage.setItem("p9-mode-default:" + a, m) : localStorage.removeItem("p9-mode-default:" + a)
    setMode((now) => ({ ...now, [a]: m })); setSaving(a); void save(a, "mode", m).finally(() => setSaving(null))
  }
  // A loosened mode asks first, in red, unless Don't show again was ticked for it (the old screen's looseOk).
  const pickMode = (a: string, m: string) => (LOOSE as Record<string, string>)[m] && !localStorage.getItem("p9-mode-ok:" + m) ? setAsk({ a, m }) : setStart(a, m)
  const answer = (v: string) => { const q = ask; setAsk(null); if (!q || v === "no") return; if (v === "never") localStorage.setItem("p9-mode-ok:" + q.m, "1"); setStart(q.a, q.m) }
  const agents = Object.keys(modes)
  return (
    <div data-slot="settings-starts" className="flex flex-col divide-y divide-border">
      <Heading title="New chats start in" info={STARTS_INFO} />
      {!agents.length && <Note>Waiting for the agents' modes from P9; open Settings again in a moment.</Note>}
      {agents.map((a) => {
        const name = agentsById[a]?.name ?? a, effort = (lastPickers as Record<string, any[]>)[a]?.find((p) => pickerKind(p) === "effort")
        const ml: Opt[] = (lastModels as Record<string, { options: Opt[] }>)[a]?.options ?? [], el: Opt[] = effort?.options ?? []
        // Which one the agent's own default is, unless its name already says so.
        const own = (list: Opt[], v?: string) => { const n = list.find((o) => o.value === v)?.name; return n && !/default/i.test(n) ? ` (${n})` : "" }
        const def = (listDef as Record<string, any>)[a]
        const fallback = agentsById[a]?.effortDefaultFrom
        const defaultEffortLabel = fallback && starts?.[fallback]?.effort
          ? `Use ${agentsById[fallback]?.name ?? fallback}'s default effort`
          : "Agent's default" + own(el, def?.pickers?.[effort?.id])
        const mine = mode[a] ?? "", kept = starts?.[a]?.mode
        // With none kept, workers start in the agent's own worker mode.
        const workers = kept || (starts && mine ? agentsById[a]?.auto : undefined)
        return (
          <React.Fragment key={a}>
          <Row title={name} note={ml.length || el.length ? undefined : `Start one ${name} chat first: its models and efforts are listed here after that.`}>
            <div className="flex flex-wrap justify-end gap-1.5">
              <Pick label={`Default mode for ${name}`} value={mode[a] ?? (defaultMode(a) || "")} off={false} change={(v) => pickMode(a, v)}
                choices={[["", "Last mode picked"], ...(modes as Record<string, string[]>)[a].map((m) => [m, m] as [string, string])]} />
              <Pick label={`Default model for ${name}`} value={starts?.[a]?.model ?? ""} off={!starts} change={(v) => save(a, "model", v)}
                choices={[["", "Agent's default" + own(ml, def?.model)], ...ml.map((o) => [o.value, o.name] as [string, string])]} />
              <Pick label={`Default effort for ${name}`} value={starts?.[a]?.effort ?? ""} off={!starts} change={(v) => save(a, "effort", v)}
                choices={[["", defaultEffortLabel], ...el.map((o) => [o.value, o.name] as [string, string])]} />
            </div>
          </Row>
          {workers && workers !== mine && saving !== a && (
            <Row title="" note={`Workers of ${name} start in ${workers} while Unrestricted mode is on: ${kept ? "it was picked on another device or earlier" : "no pick is kept for them"}.`}>
              <Button variant="outline" size="sm" aria-label={`Workers of ${name}: ${mine ? "use " + mine : "clear"}`} onClick={() => save(a, "mode", mine)}>{mine ? "Use " + mine : "Clear"}</Button>
            </Row>
          )}
          </React.Fragment>
        )
      })}
      {!starts && agents.length > 0 && <Note>Reading the default models and efforts from P9…</Note>}
      {note && <Note alert>{note}</Note>}
      <Dialog open={!!ask} onOpenChange={(open) => { if (!open) answer("no") }}>
        <DialogContent data-slot="starts-ask" showCloseButton={false} className="sm:max-w-md">
          <DialogTitle className="text-destructive">{ask && `Turn on ${ask.m} for ${agentsById[ask.a]?.name ?? ask.a}?`}</DialogTitle>
          <DialogDescription>{ask && (LOOSE as Record<string, string>)[ask.m]}</DialogDescription>
          <p className="text-xs text-muted-foreground">New chats start in it. The agent lock in Settings still overrides it.</p>
          <DialogFooter>
            <Button variant="outline" autoFocus onClick={() => answer("no")}>Cancel</Button>
            <Button variant="outline" onClick={() => answer("never")}>Turn on, don't show again</Button>
            <Button variant="destructive" onClick={() => answer("yes")}>Turn on</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
const STARTS_INFO = "The mode a new chat started on this device starts in, per agent; the model and effort are the same on all of them. Last mode picked: the mode you picked last in a chat. Full access and Bypass permissions ask first, in red, unless you ticked Don't show again for them; a loosened last pick does not start a new chat on its own. The agent lock still wins."

export default function ChatFocusPage() {
  if (!ownChat()) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><StartsIn /><Chats /><Notices /></div>
}
