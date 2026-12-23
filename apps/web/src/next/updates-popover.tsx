// The sidebar's Updates popover: P9 and each agent program P9 runs (Claude Code, Codex), one row each. A row offers its
// update, or a green check when it is up to date; a program that is missing shows its official install command to copy.
import * as React from "react"
import { CopyIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Row, DesktopUpdate, PhoneUpdate, UpToDate } from "./settings"
import { onPhone } from "./settings-core"
import { phoneChat } from "./phone-chat.mjs"

// GET /setup/programs: the version here, npm's newest, and the official commands. error: not-installed, no-version, too-old.
type Program = { id: string; name: string; version: string | null; latest: string | null; error: string | null; message: string | null; install: string; update: string }
const chat = (action: string, body: object = {}): Promise<{ status: number; body: any }> => {
  const w = (window as any).p9
  return (w?.chat?.bind(w) ?? phoneChat())(action, body).catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }))
}
const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = React.useState(false)
  return (
    <Button variant="outline" size="sm" aria-label="Copy the command"
      onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }, () => {})}>
      <CopyIcon />{done ? "Copied" : "Copy"}
    </Button>
  )
}

function ProgramRow({ p, reload }: { p: Program; reload: (p: Program) => void }) {
  const [busy, setBusy] = React.useState(false), [said, setSaid] = React.useState<{ text: string; bad: boolean } | null>(null)
  const update = async () => {
    setBusy(true); setSaid(null)
    const r = await chat("updateProgram", { agent: p.id })
    setBusy(false)
    if (r.body?.error === "update-running") return setSaid({ text: `${p.name} is already updating. Reopen this in a minute to see its version.`, bad: false })
    if (r.status !== 200) return setSaid({ text: `${p.name} did not update (${r.body?.detail ?? r.body?.error ?? "HTTP " + r.status}). In a terminal: ${p.update}`, bad: true })
    reload(r.body.program)
    // The version read again decides: an update command can exit 0 and change nothing.
    setSaid(r.body.after && r.body.after !== r.body.before ? { text: `Updated from ${r.body.before} to ${r.body.after}.`, bad: false }
      : { text: `${p.name} is still ${r.body.after ?? r.body.before}.${r.body.output ? " It said: " + r.body.output.split("\n").slice(-2).join(" ") : ""} In a terminal: ${p.update}`, bad: true })
  }
  if (p.error === "not-installed" || p.error === "no-version")
    return <Row title={p.name} note={p.message ?? undefined} bad><code className="max-w-full break-all rounded bg-muted px-1.5 py-0.5 text-xs">{p.install}</code><Copy text={p.install} /></Row>
  const behind = p.error === "too-old" || (!!p.version && !!p.latest && newer(p.latest, p.version))
  const note = said?.text ?? (p.error === "too-old" ? p.message! : behind ? `${p.name} ${p.latest} is out (this computer has ${p.version}).`
    : `${p.name} ${p.version}` + (p.latest ? " is the newest." : "; the newest release could not be checked."))
  return (
    <Row title={p.name} note={note} bad={said?.bad || p.error === "too-old"}>
      {behind ? <Button size="sm" disabled={busy} onClick={update}>{busy ? "Updating…" : "Update"}</Button> : p.latest ? <UpToDate /> : null}
    </Row>
  )
}

export function UpdatesList() {
  const [programs, setPrograms] = React.useState<Program[] | null>(null), [lost, setLost] = React.useState<string | null>(null)
  React.useEffect(() => {
    void chat("programs").then((r) => (r.status === 200 ? setPrograms(r.body.programs) : setLost(r.body?.error ?? "HTTP " + r.status)))
  }, [])
  const reload = (p: Program) => setPrograms((all) => all?.map((q) => (q.id === p.id ? p : q)) ?? null)
  return (
    <div data-slot="updates-list" className="flex flex-col divide-y divide-border">
      {onPhone() ? <PhoneUpdate /> : <DesktopUpdate />}
      {lost ? <Row title="Agent programs" note={`Could not check the agents' programs (${lost}).`} bad>{null}</Row>
        : !programs ? <Row title="Agent programs" note="Checking the agents' programs…">{null}</Row>
        : programs.map((p) => <ProgramRow key={p.id} p={p} reload={reload} />)}
    </div>
  )
}

// Anchored on the footer's Updates button (the phone drawer's too), as Scheduled jobs is; a click on that button toggles it.
export default function Updates({ close }: { close: () => void }) {
  const [anchor] = React.useState(() => document.querySelector('[data-slot="sidebar-footer-updates"]'))
  return (
    <Popover open onOpenChange={(o, d) => { if (!o && !(d?.event?.target instanceof Node && anchor?.contains(d.event.target))) close() }}>
      <PopoverContent anchor={anchor} side="top" align="start" data-slot="updates" className="max-h-[calc(100dvh-6rem)] w-[min(24rem,calc(100vw-1rem))] overflow-y-auto">
        <PopoverTitle>Updates</PopoverTitle>
        <UpdatesList />
      </PopoverContent>
    </Popover>
  )
}
