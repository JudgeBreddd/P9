// What P9 remembers for the user, as rows of the Library and of a project's page (library-rows.tsx): ideas, a project's
// decisions, the user's own rules for every chat and the ones P9 learned. And Settings > Chat Focus > Learn how I work.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { Pick, Row } from "./settings"
import { Rows, machineOf, useItems, useWindows, type Lib, type LibStore, type Machine } from "./library-rows"
import { refusal } from "../helpers.mjs"

type Chat = { id: string; title: string }
export type Sent = Chat & { at: number; here?: boolean } // a chat an idea was put in, the newest first; here: the idea's own P9 has it
// what: own is the user's text for every chat.
export type Memo = { id: string; what: "own" | "rule" | "idea" | "decision"; words: string; topic?: string; checked?: boolean; edited?: boolean; said?: number; chats?: number; max?: number; from: Chat[]; learn?: Learn; every?: boolean; sent?: Sent[] }
export type Learn = "on" | "mine" | "off" // as the daemon says it (project-pages.mjs learn)
type Answer = { status?: number; body?: any }
type Words = { title: string; note: string; start: string; max: number; own?: boolean; keep: string; project?: string; machine?: Machine; save: (words: string, project: string) => Promise<Answer> }

const HEAVY = 8000 // characters of the user's own rules past which the page says what they cost; it never blocks
const WHY: Record<string, string> = {
  "not-a-preference": "a rule says how you like things done. It can't give permission, or hold a secret or a private fact",
  "rules-full": "your own rules are full (32,000 characters). Shorten them first",
  "unknown-line": "it changed meanwhile. The list is read again",
  "unknown-rule": "it changed meanwhile. The list is read again",
  "request-refused": "P9 can't keep that text",
  "unknown-project": "that project is gone",
}
const told = async (p: Promise<Answer>): Promise<Answer> => { const r = await p; return r.status === 200 || !WHY[r.body?.error] ? r : { ...r, body: { ...r.body, reason: WHY[r.body.error] } } }
const count = (n: number) => `${n.toLocaleString()} character${n === 1 ? "" : "s"}`
const day = (at?: number) => (at ? new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "")

// The rows of one tab, from what its machine answered. A row's project is null for what every chat gets.
type Shown = { raw: Memo; project: string | null; line: string }
export async function readMemory(store: LibStore, tab: "ideas" | "rules" | "decisions" | "pageIdeas", project: string | null): Promise<{ rows?: Shown[]; bad?: string }> {
  const r = await (tab === "ideas" ? store.memoryIdeas() : tab === "rules" ? store.memory() : store.projectMemory(project!))
  if (r.status !== 200) return { bad: r.status === 404 ? "Not shown: that P9 is too old to keep these. Update it." : "Could not be read: P9 did not answer. It is asked again when you come back to this window." }
  const b = r.body
  if (tab === "rules") {
    const learn: Learn = b.learn, off = learn === "off" ? "not sent: Learn how I work is off" : ""
    return { bad: b.notes || learn !== "on" ? undefined : "Learned rules are paused: they need Keep notes for every chat.", rows: [
      { project: null, raw: { id: "own", what: "own", words: b.text, max: b.max, from: [], learn }, line: [b.text.trim() ? count(b.text.length) : "nothing written yet", b.text.length > HEAVY && "every chat pays to read all of it", off].filter(Boolean).join(" · ") },
      ...b.rules.map((x: any): Shown => ({ project: x.project === "every" ? null : x.project, raw: { id: x.key, what: "rule", words: x.words, topic: x.topic, edited: x.edited, said: x.said, chats: x.chats, from: x.from ?? [], learn, every: x.project === "every" },
        line: ["learned", x.chats === 1 ? "from 1 chat" : `from ${x.chats} chats`, x.edited && "edited by you", learn === "mine" ? "not sent: you chose Only what I write" : off].filter(Boolean).join(" · ") })),
    ] }
  }
  const what = tab === "decisions" ? "decision" : "idea"
  return { bad: b.on ? undefined : `Keep notes for every chat is off, so no new ${what === "decision" ? "decisions" : "ideas"} come in from chats.`,
    rows: (what === "decision" ? b.decisions : b.ideas).map((x: any): Shown => ({ project: project ?? x.project ?? null, raw: { id: x.id, what, words: x.words, topic: x.topic, checked: x.checked, edited: x.edited, said: x.said, from: x.from ? [x.from] : [], sent: x.sent },
      line: [x.topic !== x.words && x.topic, day(x.said), x.seeded && "from a chat before P9", !x.checked && "the agent's reading", x.edited && "edited by you"].filter(Boolean).join(" · ") })) }
}

const LONG = { rule: 300, line: 600 } // as the daemon takes them (project-memory.mjs)
export function memoActs(m: Memo, project: string | null, machine: Machine, lib: Lib, ask: (w: Words) => void, send: (m: Memo, project: string | null, machine: Machine) => void) {
  const st = machine.store!, line = (words: string | null) => told(st.memoryLines({ line: m.id, words })), rule = (words: string | null) => told(st.memory({ rule: m.id, words }))
  const edit = (title: string, note: string, max: number, save: Words["save"]) => ({ label: "Edit", main: true, go: () => ask({ title, note, start: m.words, max, keep: machine.id + ":" + m.id, own: m.what === "own", save }) })
  const drop = (p: () => Promise<Answer>) => ({ label: "Delete", fail: "Not deleted", gone: true, go: p })
  if (m.what === "own") return [edit("Your rules for every chat", "How you want every agent to work. Sent to each chat as you write it; what you write for one project, on its page, comes on top.", m.max ?? 32000, (text) => told(st.memory({ text })))]
  if (m.what === "rule") return [edit("Edit a learned rule", project ? "Sent to every chat in its project." : m.every ? "Sent to every chat." : "Sent to every chat outside a project.", LONG.rule, rule),
    { label: "Make it mine", fail: "Not moved", gone: true, go: () => told(st.memory({ rule: m.id, mine: true })),
      done: project ? `Moved to ${[...lib.projects, ...lib.archived].find((p) => p.id === project)?.name ?? "its project"}'s instructions.` : "Moved to your rules for every chat." }, drop(() => rule(null))]
  const words = edit(m.what === "decision" ? "Edit a decision" : "Edit an idea", "Your words replace what the chats' notes say about it.", LONG.line, line)
  if (m.what === "decision") return [words, drop(() => line(null))]
  // An older P9 keeps no chats of an idea (sent), and can't move one either.
  const place = m.sent && { project: project ?? "", machine, save: (text: string, to: string) => (to === (project ?? "") ? line(text) : told(st.memoryLines({ line: m.id, words: text, project: to || null }))) }
  return [{ label: "Send to chat", main: true, go: () => send(m, project, machine) }, { ...words, main: false, go: () => ask({ title: "Edit an idea", note: "Your words replace what the chats' notes say about it.", start: m.words, max: LONG.line, keep: machine.id + ":" + m.id, save: line, ...place }) }, drop(() => line(null))]
}
export const newIdea = (lib: Lib, project: string): Words => ({ title: "Add an idea", note: "It waits here until you delete it. Send it to a chat when you want to work on it.", start: "", max: LONG.line, keep: "idea", project,
  save: (idea, id) => told(machineOf(lib, id || null).store!.memoryLines({ idea, project: id || null })) })

// A chat an idea was sent to: under its name now, or gone once every machine's chats are read and it is in none.
const chats = (n: number) => (n === 1 ? "1 chat" : `${n} chats`)
const listed = (c: Sent, lib: Lib) => lib.chats.find((x) => x.id === c.id)
const gone = (c: Sent, lib: Lib) => lib.chatsIn && !c.here && !listed(c, lib)
const nameOf = (c: Sent, lib: Lib) => (gone(c, lib) ? "a deleted chat" : listed(c, lib)?.title ?? c.title)
const NAMED = 20 // the most earlier chats named in the box
// What goes in a chat's box: the idea, and in which other chats it was tried.
export const ideaText = (m: Memo, chat: string | null, lib: Lib) => {
  const past = (m.sent ?? []).filter((c) => c.id !== chat), more = past.length - NAMED
  return past.length ? `${m.words}\nI've tried this before, in ${chats(past.length)}: ${past.slice(0, NAMED).map((c) => nameOf(c, lib)).join(", ")}${more > 0 ? ` and ${more} more` : ""}.` : m.words
}
const ChatLink = ({ c, lib }: { c: Chat; lib: Lib }) => <Button type="button" variant="link" size="xs" className="h-auto max-w-full min-w-0 px-1 py-0 max-sm:min-h-9" onClick={() => lib.openChat(c.id)}><span className="truncate">{c.title}</span></Button>
// Under an opened row: where it was said, and the chats an idea was sent to.
export const Said = ({ m, lib }: { m: Memo; lib: Lib }) => m.what === "own" || (m.what === "idea" && !m.from.length && !m.sent?.length) ? null : (
  // An idea's row has its topic and day already. Its links start where the words beside and above them do: -ml-1.25 (5px) is their own edge.
  <span className={"flex flex-wrap items-center gap-x-1 text-muted-foreground" + (m.what === "idea" ? " [&_button]:-ml-1.25" : "")}>
    {m.what === "idea" ? !!m.from.length && "From" : [m.topic, day(m.said)].filter(Boolean).join(" · ")}
    {m.from.map((c) => <ChatLink key={c.id} c={c} lib={lib} />)}
    {!!m.sent?.length && (
      <span data-slot="idea-sent" className="flex w-full flex-col pt-1">
        <span className="text-foreground">Sent to {chats(m.sent.length)}</span>
        {m.sent.map((c) => <span key={c.id} className="flex min-w-0 items-center gap-x-1">{listed(c, lib) ? <ChatLink c={listed(c, lib)!} lib={lib} /> : <span className="truncate">{gone(c, lib) ? "A deleted chat" : c.title}</span>}<span className="shrink-0">· {day(c.at)}</span></span>)}
      </span>
    )}
  </span>
)

// The one box these are written in. What is typed is kept on this device until it is saved or discarded.
const DRAFT = "p9-memory-draft:"
// from: the text it was started on. When that has changed since, the draft would undo the change, so it is only offered.
const saved = (k: string): { t: string; from: string } | null => { try { const v = JSON.parse(localStorage.getItem(DRAFT + k) ?? "null"); return typeof v?.t === "string" ? v : null } catch { return null } }
const store = (k: string, t: string | null, from = "") => { try { if (t === null) localStorage.removeItem(DRAFT + k); else localStorage.setItem(DRAFT + k, JSON.stringify({ t, from })) } catch { /* storage off: it lasts as long as this window */ } }
export function WordsWindow({ at, lib, close }: { at: Words; lib: Lib; close: (saved: boolean) => void }) {
  const [old, setOld] = React.useState(() => { const d = saved(at.keep); return d && d.from !== at.start ? d.t : null })
  const [text, setText] = React.useState(() => (old === null ? saved(at.keep)?.t : null) ?? at.start), [project, setProject] = React.useState(at.project ?? "")
  const [busy, setBusy] = React.useState(false), [err, setErr] = React.useState("")
  // Its project stays under its own name also while its machine is away and lists none.
  const offered = [...lib.projects, ...lib.archived.filter((p) => p.id === at.project)].filter((p) => (at.machine ? machineOf(lib, p.id).id === at.machine.id : !machineOf(lib, p.id).down))
  const now = offered.find((p) => p.id === project), known = React.useRef(now); if (now) known.current = now
  const type = (t: string) => { setText(t); setErr(""); store(at.keep, t === at.start ? null : t, at.start) }
  const over = text.length > at.max, dirty = text !== at.start || (!!at.machine && project !== at.project)
  const save = async () => {
    setBusy(true); setErr("")
    const r = await at.save(at.own ? text : text.trim(), project).catch((): Answer => ({}))
    setBusy(false)
    if (r.status === 200) { store(at.keep, null); close(true) } else setErr(`Not saved: ${refusal(r)}.`)
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) close(false) }}>
      <DialogContent data-slot="memory-words" className="flex max-h-[calc(100%-2rem)] flex-col sm:max-w-xl">
        <DialogTitle>{at.title}</DialogTitle>
        <DialogDescription>{at.note}</DialogDescription>
        {at.project !== undefined && <Row title="Project"><Pick label="Project of this idea" value={project} off={busy} change={setProject} choices={[["", "No project"], ...[...(project && !now ? [{ id: project, name: known.current?.name ?? "Its machine is away" }] : []), ...offered].map((p) => [p.id, p.name] as [string, string])]} /></Row>}
        <Textarea autoFocus aria-label={at.title} rows={at.own ? 14 : 4} value={text} disabled={busy} onChange={(e) => type(e.currentTarget.value)} className="min-h-24 text-sm" />
        <p role={over ? "alert" : undefined} data-slot="memory-size" className={"text-xs " + (over ? "text-destructive" : "text-muted-foreground")}>
          {over ? `${count(text.length)}: ${(text.length - at.max).toLocaleString()} too many.` : at.own ? count(text.length) + (text.length > HEAVY ? ". Every chat pays to read all of it, so shorter is cheaper." : "") : `${count(text.length)} of ${at.max.toLocaleString()}`}
          {dirty && saved(at.keep) !== null && `${over || (at.own && text.length > HEAVY) ? "" : "."} Not saved yet; kept here if you close this.`}
        </p>
        {old !== null && <p role="status" data-slot="memory-old" className="text-xs text-muted-foreground">This changed after you started an edit you did not save. Shown is the text as it is now. <Button type="button" variant="link" size="xs" className="h-auto px-0 py-0 max-sm:min-h-9" onClick={() => { type(old); setOld(null) }}>Use my unsaved text instead</Button></p>}
        {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
        <DialogFooter>
          {dirty && at.start !== "" && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { type(at.start); setProject(at.project ?? "") }}>Discard</Button>}
          <Button type="button" size="sm" disabled={busy || over || !dirty || (!at.own && !text.trim())} onClick={() => void save()}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const LEARN: [Learn, string][] = [["on", "Automatic"], ["mine", "Only what I write"], ["off", "Off"]]
const HOW = "Automatic: P9 also learns from what you say. If you say the same thing in 3 chats over 2 days, or say it always applies, it becomes a rule in your own words. A rule never gives permission. Only what I write: your own rules are sent and nothing is learned. Off: neither is sent; nothing is deleted."
export function LearnHow({ lib: all }: { lib: Lib }) {
  // This page's own P9, as every other switch here.
  const lib = React.useMemo(() => ({ ...all, machines: all.machines.filter((m) => m.local) }), [all])
  const st = lib.machines[0]?.store, { items, say } = useItems(lib, "rules", null), w = useWindows(lib)
  const [now, setNow] = React.useState<{ learn: Learn; lines: string[] } | null>(null), [err, setErr] = React.useState(""), turn = React.useRef(0)
  React.useEffect(() => { const n = ++turn.current; void st?.memory().then((r) => { if (n === turn.current && r.status === 200) setNow(r.body) }, () => {}) }, [st, lib.stamp])
  const pick = async (learn: string) => {
    const n = ++turn.current, r = await st!.memory({ learn }).catch((): Answer => ({}))
    if (n !== turn.current) return
    if (r.status === 200) { setNow(r.body); setErr(""); lib.bump() } else setErr("Not saved. Try again.")
  }
  return (
    <div data-slot="settings-learn" className="pb-2">
      <Row title="Learn how I work" note={HOW}><Pick label="Learn how I work" value={now?.learn ?? "on"} choices={LEARN} off={!now} change={(v) => void pick(v)} /></Row>
      {err && <p role="alert" className="py-1 text-xs text-destructive">{err}</p>}
      {[...say, w.did].filter(Boolean).map((s) => <p key={s} role="status" className="py-1 text-xs text-muted-foreground">{s}</p>)}
      <Rows items={items} lib={lib} w={w} label="Your rules" />
      {!!now?.lines?.length && (
        <details data-slot="memory-lines" className="pt-1 text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">What P9 writes around these when it sends them</summary>
          <ul className="flex list-disc flex-col gap-1 pl-4">{now.lines.map((line) => <li key={line} className="wrap-anywhere">{line}</li>)}</ul>
        </details>
      )}
      {w.node}
    </div>
  )
}
