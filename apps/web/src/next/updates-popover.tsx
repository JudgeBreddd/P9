// The sidebar's Updates popover: P9 and each agent program P9 runs (Claude Code, Codex, Antigravity), one row each. A row offers its
// update, or a green check when it is up to date; a program that is missing shows its official install command to copy.
import * as React from "react"
import { CopyIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Row, DesktopUpdate, PhoneUpdate, UpToDate } from "./settings"
import { Box, onPhone } from "./settings-core"
import { PING_NOTE } from "../helpers.mjs"

import { behind, chat, type Program } from "./programs"

function Copy({ text }: { text: string }) {
  const [done, setDone] = React.useState(false)
  return (
    <Button variant="outline" size="sm" aria-label="Copy the command"
      onClick={() => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }, () => {})}>
      <CopyIcon />{done ? "Copied" : "Copy"}
    </Button>
  )
}

// The program's own update, run by P9: said is what came of it.
function useUpdate(p: Program, reload: (p: Program) => void) {
  const [busy, setBusy] = React.useState(false), [said, setSaid] = React.useState<{ text: string; bad: boolean } | null>(null)
  const update = async () => {
    setBusy(true); setSaid(null)
    const r = await chat("updateProgram", { agent: p.id })
    setBusy(false)
    if (r.body?.error === "update-running") return setSaid({ text: `${p.name} is already updating. Reopen this in a minute to see its version.`, bad: false })
    if (r.status !== 200) return setSaid({ text: `${p.name} did not update (${r.body?.detail ?? r.body?.error ?? "HTTP " + r.status}). In a terminal: ${p.update}`, bad: true })
    reload(r.body.program)
    // The version read again decides: an update command can exit 0 and change nothing, or stop short of what P9 needs.
    const moved = r.body.after && r.body.after !== r.body.before, old = r.body.program.error === "too-old"
    setSaid(moved && !old ? { text: `Updated from ${r.body.before} to ${r.body.after}.`, bad: false }
      // Updated elsewhere (another button, a terminal) since this one was drawn.
      : p.error === "too-old" && !old ? { text: `${p.name} is ${r.body.after} now.`, bad: false }
      : { text: `${p.name} ${moved ? `is now ${r.body.after}, still too old for P9` : `is still ${r.body.after ?? r.body.before}`}.${r.body.output ? " It said: " + r.body.output.split("\n").slice(-2).join(" ") : ""} In a terminal: ${p.update}`, bad: true })
  }
  return { busy, said, update }
}

function ProgramRow({ p, reload }: { p: Program; reload: (p: Program) => void }) {
  const { busy, said, update } = useUpdate(p, reload)
  if (p.error === "not-installed" || p.error === "no-version")
    return <Row title={p.name} note={p.message ?? undefined} bad><code className="max-w-full break-all rounded bg-muted px-1.5 py-0.5 text-xs">{p.install}</code><Copy text={p.install} /></Row>
  const waits = behind(p)
  const note = said?.text ?? (p.error === "too-old" ? p.message! : waits ? `${p.name} ${p.latest} is out (this computer has ${p.version}).`
    : `${p.name} ${p.version}` + (p.latest ? " is the newest." : "; the newest release could not be checked."))
  return (
    <Row title={p.name} note={note} bad={said?.bad || p.error === "too-old"}>
      {waits ? <Button size="sm" disabled={busy} onClick={update}>{busy ? "Updating…" : "Update"}</Button> : p.latest ? <UpToDate /> : null}
    </Row>
  )
}

// Beside a message that says a program is too old for P9 (a chat's error, the wizard, a sign-in): Update for each one it
// names. Nothing for one updated since.
export function TooOld({ text }: { text: string }) {
  const [programs, setPrograms] = React.useState<Program[] | null>([])
  React.useEffect(() => {
    void chat("programs", { latest: false }).then((r) => setPrograms(r.status === 200 ? r.body.programs.filter((p: Program) => p.error === "too-old" && text.includes(p.name + " ")) : null))
  }, [text])
  if (!programs) return <span className="text-xs text-muted-foreground">Open Updates in the sidebar to update it.</span>
  return <>{programs.map((p) => <TooOldButton key={p.id} was={p} />)}</>
}
function TooOldButton({ was }: { was: Program }) {
  const [p, setP] = React.useState(was)
  // The sidebar's arrow reads the programs again (NextApp).
  const { busy, said, update } = useUpdate(p, (now) => { setP(now); dispatchEvent(new Event("p9:programs")) })
  return (
    <span data-slot="too-old" className="inline-flex flex-wrap items-center gap-2">
      {p.error === "too-old" && <Button type="button" variant="outline" size="xs" disabled={busy} onClick={update}>{busy ? "Updating…" : "Update " + p.name}</Button>}
      {said && <span role={said.bad ? "alert" : "status"} className={said.bad ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{said.text}</span>}
    </span>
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

export type News = { version: string; from: string | null; link: string; ping?: boolean; changes: string[] }

// What's new, once after an update (NextApp mounts it while there is news). ping: the usage ping, asked here once and
// ticked; closing keeps it on.
export function WhatsNew({ news, openLink, close }: { news: News; openLink: (href: string) => void; close: () => void }) {
  const [ping, setPing] = React.useState(true)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="whats-new" showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
        <DialogTitle>Updated to {news.version}</DialogTitle>
        <DialogDescription render={<div />} className="min-h-0 overflow-y-auto text-sm text-foreground">
          <p>P9 went from {news.from || "an earlier version"} to {news.version}.{news.changes.length ? " What changed:" : ""}</p>
          {news.changes.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5">{news.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
        </DialogDescription>
        {news.ping && <p data-slot="ping-ask" className="text-sm">The usage ping is on. Untick it to turn it off; Settings → Privacy changes it later.{" "}
          <Button variant="link" className="h-auto p-0" onClick={() => openLink("https://github.com/JudgeBreddd/P9/blob/main/SECURITY.md#usage-ping")}>What is sent</Button></p>}
        {news.ping && <Box title="Send a usage ping" on={ping} busy={false} note={PING_NOTE}
          change={(on) => (window as any).p9.ping(on).then((p: { on: boolean }) => setPing(p.on), () => {})} />}
        <DialogFooter>
          <Button variant="outline" onClick={() => openLink(news.link)}>Full list of changes</Button>
          <Button variant="outline" autoFocus onClick={close}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
