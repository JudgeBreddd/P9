// Settings > Chat Focus on /next: the old screen's Notices and Chats groups.
// Both are the daemon's settings (GET and POST /notices, /auto-archive, /idle-stop, /asks, /front); each change shows what P9 answers.
// Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { Box, Pick, Row } from "./settings"
import { NOTICES, CHATS, DELEGATION, hoursText, minutesText } from "../delegation.mjs"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { modes, LOOSE } from "../helpers.mjs"
import { defaultMode } from "../security.mjs"
import { ownCall, ownChat, phoneRequest } from "./phone-chat.mjs"
import { lazy } from "./lazy"
import { ORDER } from "./macro-form"
import { seen } from "../schedule-rules.mjs"
import type { FolderPick } from "./remote-folders"
import type { Lib } from "./library-rows"
import { LearnHow } from "./memory"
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

// One on/off setting the daemon keeps on a route of its own (action: its GET and POST). Its words stay in this chunk:
// delegation.mjs loads at startup.
function Switch({ action, title, note: help }: { action: string; title: string; note: string }) {
  const [on, setOn] = React.useState<boolean | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    const failed = title + ": P9 did not answer. Open Settings again to retry."
    ownCall(action).then((r: any) => { if (r?.status === 200) setOn(r.body.on === true); else setNote(r?.status === 404 ? title + ": the P9 this window is on does not have it yet." : failed) }, () => setNote(failed))
  }, [])
  const change = async (want: boolean) => {
    const r: any = await ownCall(action, { on: want }).catch(() => null)
    if (r?.status === 200) { setOn(r.body.on); setNote("") } else setNote(CHATS.notSaved)
  }
  return <>
    <Box title={title} note={help} on={on === true} busy={on === null} change={change} />
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}
// A PR's news wakes its chat (server pr-wake.mjs); a chat a usage limit stopped goes on by itself (limit-resume.mjs); a long
// idle chat is compacted before its cache ends (keep-warm.mjs).
const WAKE = {
  title: 'Wake a chat when its PR has news',
  note: 'News is checks finishing, a merge conflict, or a review or comment from someone with write access. P9 then sends the chat a message and it carries on, idle or stopped for sitting idle. Each wake is a turn on your usage, and costs more when the chat has been quiet for over an hour. At most 6 a day for one pull request without a message from you. A chat\'s menu turns it off for that chat.',
}
const LIMIT = {
  title: "Resume chats when usage resets",
  note: "When a usage limit stops a chat, it carries on by itself after the limit resets. You can still resume or cancel each chat.",
}
const COMPACT = {
  title: "Compact long idle chats",
  note: "Claude chats only. Before a long idle chat's cache runs out, P9 shortens what the agent remembers, so coming back costs less.",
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
  reach: { front: (name: string) => `A ${name} chat takes it when it starts, or when you reload it here.`, lane: () => 'Reaches the back lane at its next event.' } as Record<string, (name: string) => string>,
  // A window with linked machines shows their chats too, and each machine's chats read the prompt saved on that machine.
  where: (machine: string) => `Saves on ${machine}, for the chats that run there.`,
  unsaved: 'Not saved yet. Your text is kept on this device until you save or discard it.',
  long: (n: number, max: number) => `${n.toLocaleString()} characters. The most P9 can save is ${max.toLocaleString()}.`,
  // Which prompt the open chat has (GET /front, has).
  has: {
    current: (name) => `The open ${name} chat has this prompt.`,
    // Under unsaved text, "this prompt" would read as that text.
    currentUnsaved: (name) => `The open ${name} chat has the last saved prompt.`,
    old: (name) => `The open ${name} chat does not have the saved prompt yet. Reload keeps its conversation and its workers running. Its next message reads the whole conversation again.`,
    waiting: (name) => `Reloading. This waits until ${name} and anything it runs itself is done.`,
    // Its agent does not tell P9 which commands it left running (unseen).
    oldUnseen: (name) => `The open ${name} chat does not have the saved prompt yet. Reload keeps its conversation and its workers running, but ends any command ${name} itself still runs in the background: P9 cannot see those for this agent. Its next message reads the whole conversation again.`,
    waitingUnseen: (name) => `Reloading. This waits until ${name}'s turn is done.`,
    next: (name) => `The open ${name} chat is stopped. It takes the saved prompt with your next message.`,
  } as Record<string, (name: string) => string>,
  notReloaded: 'P9 did not reload the chat. Try again.',
  changed: 'Differs from the shipped prompt.',
}
type Prompt = { text: string; shipped: string; changed: boolean }
type FrontNow = { on: boolean; wake?: boolean; name: string; prompts?: Record<string, Prompt>; has?: string | null; max?: number; machine?: string; machineId?: string; unseen?: boolean }
// Text typed and not saved, kept on this device per machine (its id: a rename keeps it) and prompt, so closing the popover or P9 loses none of it.
const draftKey = (front: Pick<FrontNow, "machineId">, kind: string) => `p9-prompt-draft:${front.machineId ?? ""}:${kind}`
const draftOf = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const keepDraft = (key: string, text: string | null) => { try { if (text === null) localStorage.removeItem(key); else localStorage.setItem(key, text) } catch { /* storage off: the text lasts as long as this page */ } }
// One prompt's button and its popover: the text to edit, Save, Reset to the shipped one, and the open chat's Reload.
// bad: why a text can't be saved. children: more to read under the text.
function PromptEdit({ kind, front, save, reload, read, label = FRONT.prompts[kind](front.name), reach = FRONT.reach[kind](front.name), bad, children }: { kind: string; front: Pick<FrontNow, "name" | "prompts" | "has" | "max" | "machine" | "machineId" | "unseen">; save: (kind: string, text: string | null) => Promise<boolean>; reload?: () => Promise<boolean>; read: () => void; label?: string; reach?: string; bad?: (text: string) => string; children?: React.ReactNode }) {
  const prompt = front.prompts![kind], name = front.name, key = draftKey(front, kind)
  const [open, setOpen] = React.useState(false), [busy, setBusy] = React.useState(false), [failed, setFailed] = React.useState("")
  const [draft, setDraft] = React.useState(() => draftOf(key)) // null: nothing typed since the last save
  const dirty = draft !== null && draft !== prompt.text, text = draft ?? prompt.text, over = front.max !== undefined && text.length > front.max
  const wrong = failed || (over ? FRONT.long(text.length, front.max!) : bad?.(text))
  const has = kind === "front" ? front.has : null
  const type = (t: string | null) => { setDraft(t); keepDraft(key, t === prompt.text ? null : t); setFailed("") }
  const act = async (what: () => Promise<boolean>, no: string) => { setBusy(true); setFailed(""); const ok = await what(); setBusy(false); if (!ok) setFailed(no); return ok }
  const go = async (t: string | null) => { if (await act(() => save(kind, t), CHATS.notSaved)) type(null) }
  // Read again as it opens, and while a reload waits, so the line below says what the chat has now.
  const fresh = React.useRef(read); fresh.current = read
  React.useEffect(() => { if (open) fresh.current() }, [open])
  React.useEffect(() => {
    if (!open || has !== "waiting") return
    const timer = setInterval(() => fresh.current(), 1000)
    return () => clearInterval(timer)
  }, [open, has])
  return (
    <Popover open={open} onOpenChange={(o) => { if (!busy) setOpen(o) }}>
      <PopoverTrigger render={<Button type="button" variant="outline" size="xs" data-slot="settings-front-prompt" data-prompt={kind} />}>
        {label}{dirty ? " (not saved)" : prompt.changed && " (edited)"}
      </PopoverTrigger>
      {/* As tall as the screen at most, and on it even when a keyboard hides its button (sticky): the text shrinks and scrolls, so the buttons always show. Its side margins centre it on a phone. */}
      <PopoverContent align="start" sticky data-slot="front-prompt-pop" className="max-h-(--available-height) w-[min(36rem,calc(100vw-2rem))] gap-2 overflow-y-auto p-2 max-sm:mx-2.75">
        <PopoverTitle>{label}</PopoverTitle>
        {front.machine && <p data-slot="front-prompt-machine" className="text-xs">{FRONT.where(front.machine)}</p>}
        <p className="text-xs text-muted-foreground">{reach}{prompt.changed && ' ' + FRONT.changed}</p>
        <Textarea rows={14} value={text} disabled={busy} aria-label="Text" onChange={(e) => type(e.target.value)} className="min-h-24 font-mono text-xs" />
        {wrong && <p role="alert" className="text-xs text-destructive">{wrong}</p>}
        {dirty && <p role="status" data-slot="front-prompt-unsaved" className="text-xs">{FRONT.unsaved}</p>}
        {children}
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button type="button" variant="ghost" size="xs" disabled={busy || (!prompt.changed && text === prompt.shipped)} data-slot="front-prompt-reset" onClick={() => go(null)}>Reset to default</Button>
          {dirty ? <Button type="button" variant="ghost" size="xs" disabled={busy} data-slot="front-prompt-discard" onClick={() => type(null)}>Discard</Button>
            : <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => setOpen(false)}>Close</Button>}
          <Button type="button" size="xs" disabled={busy || !text.trim() || !dirty || over || !!bad?.(text)} data-slot="front-prompt-save" onClick={() => go(text)}>Save</Button>
        </div>
        {has && FRONT.has[has] && <div className="flex items-center justify-between gap-2 border-t border-border pt-2">
          <p role="status" data-slot="front-prompt-has" data-has={has} className="text-xs text-muted-foreground">{(dirty && FRONT.has[has + "Unsaved"] || front.unseen && FRONT.has[has + "Unseen"] || FRONT.has[has])(name)}</p>
          {(has === "old" || has === "waiting") && <Button type="button" variant="outline" size="xs" disabled={busy || has === "waiting"} data-slot="front-prompt-reload" onClick={() => act(reload!, FRONT.notReloaded)}>{has === "waiting" ? "Waiting…" : `Reload ${name}`}</Button>}
        </div>}
      </PopoverContent>
    </Popover>
  )
}
// The folders a front chat's workers start under without asking (the daemon's GET and POST /worker-parents). The folder picked is
// looked up by P9 first, and its real path is what the user confirms.
const RemoteFolders = lazy(() => import("./remote-folders"))
const PARENTS = {
  title: (name: string) => `Folders where ${name} may start workers`,
  row: (name: string) => `In Auto mode, ${name} starts workers in any folder under these without asking. Removing one counts from the next worker.`,
  note: (name: string) => `In Auto mode, ${name} chats can start workers in any folder under it without asking, in folders made later too. A repository's own instructions and hooks may run there. Removing it later does not stop workers already made, and does not take back a yes you gave on a card.`,
  off: "Not found, changed, or a disk does not answer.",
  failed: "P9 could not save that. Try again.",
  workspace: "The workspace needs no yes here: workers start in it without one.",
}
type Parents = { name: string; parents: { folder: string; ok: boolean }[] }
function WorkerParents({ on }: { on: boolean }) {
  const [now, setNow] = React.useState<Parents | null>(null), [pick, setPick] = React.useState<FolderPick | null>(null)
  const [bad, setBad] = React.useState<{ why: string; folder?: string } | null>(null), [busy, setBusy] = React.useState(false)
  const ask = async (body: object = {}): Promise<any> => ownCall("workerParents", body).catch(() => null)
  const read = async () => { const r = await ask(); if (r?.status === 200) setNow(r.body) }
  React.useEffect(() => { void read() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!now || (!on && !now.parents.length)) return null
  const confirm = async (path: string) => {
    setBusy(true); setBad(null)
    const r = await ask({ path, check: true })
    setBusy(false)
    if (r?.status !== 200) return setBad({ why: r?.body?.why ?? PARENTS.failed, folder: path })
    const folder: string = r.body.folder
    setPick({
      exact: folder, title: `Let ${now.name} start workers in every folder under this one?`, verb: "Allow this folder", note: PARENTS.note(now.name), ask: async () => null,
      // The press is for the folder as it was when it came on screen, so it sends that look's token and asks for no new one.
      authorize: async (path, token) => token ? ask({ path, token }) : r,
      done: (saved) => { setPick(null); if (saved !== undefined) void read() },
    })
  }
  const choose = () => {
    const files = (globalThis as any).p9?.mission
    setBad(null)
    setPick({
      title: "Choose a parent folder", verb: "Parent folder", tap: !files,
      ask: (kind, path) => files ? files(kind, { path }) : phoneRequest("GET", `/files/${kind}?` + new URLSearchParams({ path })),
      done: (path) => { setPick(null); if (path === "") setBad({ why: PARENTS.workspace }); else if (path !== undefined) void confirm(path) },
    })
  }
  const remove = async (folder: string) => {
    setBusy(true); setBad(null)
    const r = await ask({ remove: folder })
    setBusy(false)
    if (r?.status === 200) setNow(r.body); else setBad({ why: PARENTS.failed, folder })
  }
  return <div data-slot="settings-worker-parents">
    <Row title={PARENTS.title(now.name)} note={PARENTS.row(now.name)}>
      <Button variant="outline" size="sm" disabled={busy} onClick={choose}>Add a folder…</Button>
    </Row>
    {!!now.parents.length && <ul className="flex flex-col gap-1 pb-2 text-xs">{now.parents.map(({ folder, ok }) => (
      <li key={folder} className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1 basis-48"><span className={"font-mono wrap-anywhere " + ORDER}>{seen(folder)}</span>{!ok && <span className="block text-destructive">{PARENTS.off}</span>}</span>
        <Button variant="outline" size="xs" className="pointer-coarse:h-11" disabled={busy} aria-label={`Remove ${seen(folder)}`} onClick={() => void remove(folder)}>Remove</Button>
      </li>
    ))}</ul>}
    {bad && <Note alert>{bad.folder && <><span className={"font-mono wrap-anywhere " + ORDER}>{seen(bad.folder)}</span>: </>}{bad.why}</Note>}
    {pick && <React.Suspense fallback={null}><RemoteFolders pick={pick} /></React.Suspense>}
  </div>
}
// The front chat's switch, beside Asks. Off until the user
// turns it on; a save tells the live store ('p9:front'), so the button shows or hides at once.
const frontCall = (body?: { on: boolean } | { wake: boolean } | { prompt: string; text: string | null }): Promise<any> => ownCall(body === undefined ? "front" : "frontSetting", body ?? {})
function Front() {
  const [front, setFront] = React.useState<FrontNow | null>(null)
  const [note, setNote] = React.useState("")
  React.useEffect(() => {
    frontCall().then((r: any) => { if (r?.status === 200) setFront(r.body); else setNote(r?.status === 404 ? FRONT.none : FRONT.failed) }, () => setNote(FRONT.failed))
  }, [])
  // A read that a change overtook is dropped: its answer may be from before the change.
  const changes = React.useRef(0)
  const change = async (r: Promise<any>) => { changes.current++; const got = await r.catch(() => null); changes.current++; return got }
  const turn = async (to: { on: boolean } | { wake: boolean }) => {
    const r = await change(frontCall(to))
    if (r?.status === 200) { setFront(r.body); setNote(""); dispatchEvent(new Event("p9:front")) } else setNote(CHATS.notSaved)
  }
  const savePrompt = async (prompt: string, text: string | null) => {
    const r = await change(frontCall({ prompt, text }))
    if (r?.status === 200) { setFront(r.body); setNote("") }
    return r?.status === 200 // the popover says a save that failed
  }
  const reload = async () => { const r = await change(ownCall("frontReload")); if (r?.status === 200) setFront(r.body); return r?.status === 200 }
  const read = async () => { const at = changes.current, r = await frontCall().catch(() => null); if (r?.status === 200 && at === changes.current) setFront(r.body) }
  if (!front && !note) return null // its name comes from P9, so nothing is drawn before it answers
  return <>
    {front && <div data-slot="settings-front"><Box title={front.name} note={FRONT.front(front.name)} on={front.on} busy={false} change={(on) => turn({ on })} />
      {front.wake !== undefined && <Box title={`Let ${front.name} wake stopped chats`} note={FRONT.wake(front.name)} on={front.wake} busy={false} change={(wake) => turn({ wake })} />}
      <WorkerParents on={front.on} />
      {front.prompts && <div className="flex flex-wrap gap-1.5 px-3 pb-2">{Object.keys(front.prompts).map((k) => <PromptEdit key={k} kind={k} front={front} save={savePrompt} reload={reload} read={() => void read()} />)}</div>}
    </div>}
    {note && <Note alert={note === CHATS.notSaved}>{note}</Note>}
  </>
}

// The notes file every chat's agent keeps (the daemon's GET and POST /chat-notes): its switch, and every line P9 adds for it.
const KEEP = {
  on: "Each chat's agent keeps one short file of what is true now: the goal, what is next, what you decided. It reads that file after its context is compacted, or when a new agent takes over. P9 makes no extra AI call and writes nothing in your folders. An agent that asks before it edits files asks for this one too. Off: no new files or reminders; existing files stay.",
  text: 'What every chat is told',
  reach: "Added to each chat's instructions. {file} stands for the chat's own notes file. An edit reaches a chat at its next start.",
  noFile: "This text can't be saved without {file}: the agent would not know which file is its own.",
  lines: 'P9 also sends these, each only when it is true:',
  none: 'Keep notes for every chat: the P9 this window is on does not have it yet.',
  failed: 'Keep notes for every chat: P9 did not answer. Open Settings again to retry.',
}
type Keep = Prompt & { on: boolean; lines: string[]; max: number; machine?: string; machineId?: string }
const keepCall = (body: { on?: boolean; text?: string | null } = {}): Promise<any> => ownCall("chatNotes", body)
function KeepNotes({ changed }: { changed?: () => void }) {
  const [keep, setKeep] = React.useState<Keep | null>(null), [note, setNote] = React.useState("")
  // A read that a save overtook is dropped: its answer may be from before the save.
  const saves = React.useRef(0)
  const read = async () => {
    const at = saves.current, r = await keepCall().catch(() => null)
    if (at !== saves.current) return
    if (r?.status === 200) setKeep(r.body); else if (!keep) setNote(r?.status === 404 ? KEEP.none : KEEP.failed)
  }
  React.useEffect(() => { void read() }, [])
  const change = async (body: { on?: boolean; text?: string | null }) => {
    saves.current++
    const r = await keepCall(body).catch(() => null)
    saves.current++
    if (r?.status === 200) { setKeep(r.body); setNote("") }
    return r?.status === 200
  }
  const turn = async (on: boolean) => { if (await change({ on })) changed?.(); else setNote(CHATS.notSaved) } // the popover says its own failed save
  return <div data-slot="settings-notes">
    <Box title="Keep notes for every chat" note={KEEP.on} on={keep?.on === true} busy={keep === null} change={turn} />
    {keep?.on && <div className="pb-2">
      <PromptEdit kind="notes" label={KEEP.text} reach={KEEP.reach} front={{ ...keep, name: "", prompts: { notes: keep } }} save={(_, text) => change({ text })} read={() => void read()} bad={(text) => (text.includes("{file}") ? "" : KEEP.noFile)}>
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
function Chats({ lib }: { lib?: Lib }) {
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
      <Switch action="idleCompact" {...COMPACT} />
      <Switch action="prWake" {...WAKE} />
      <Row title="Memory P9 may use" note={limit?.kind === "none" ? fixed : fixed ? `${CHATS.memory} ${fixed}` : CHATS.memory}>
        <Pick label="Memory P9 may use" value={String(limit && !fixed ? limit.percent : 0)} off={!limit || !!fixed}
          choices={limitChoices(limit)} change={(v) => memory(Number(v))} />
      </Row>
      <Switch action="limitResume" {...LIMIT} />
      <NextMessage />
      <KeepNotes changed={lib?.bump} />
      {lib && <LearnHow lib={lib} />}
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

export default function ChatFocusPage({ lib }: { lib?: Lib }) {
  if (!ownChat()) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><StartsIn /><Chats lib={lib} /><Notices /></div>
}
