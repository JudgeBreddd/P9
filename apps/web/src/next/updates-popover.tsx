// The sidebar's Updates popover: P9 and each agent program P9 runs (Claude Code, Codex, Antigravity), one row each. A row offers its
// update, or a green check when it is up to date; a program that is missing shows its official install command to copy.
// With linked machines the rows are for all of them (FleetList): one press updates a product everywhere.
import * as React from "react"
import { CopyIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTitle } from "@/components/ui/popover"
import { Row, DesktopUpdate, PhoneUpdate, UpToDate } from "./settings"
import { Box } from "./settings-box"
import { onPhone } from "./settings-core"
import { PING_NOTE } from "../helpers-later.mjs"

import { look as lookOver } from "./new-build"
import { Updated } from "./lazy"
import { behind, chat, type Program } from "./programs"
import { fleetLines } from "./fleet-rows.mjs"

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

type Fleet = Parameters<typeof fleetLines>[0]
const TONE = { good: "text-(--status-green)", bad: "text-destructive", busy: "text-foreground", plain: "text-muted-foreground" } as Record<string, string>

function FleetList({ first }: { first: Fleet }) {
  const [view, setView] = React.useState(first), [lost, setLost] = React.useState(false)
  const [sent, setSent] = React.useState<string | null>(null), [said, setSaid] = React.useState<string | null>(null)
  // This window's own app, when it shows another computer's P9: that app is on no row here.
  const [away, setAway] = React.useState(false)
  React.useEffect(() => { void (window as any).p9?.server?.().then((s: any) => setAway(!!s?.host), () => {}) }, [])
  const [stays, setStays] = React.useState<string[] | null>(null)
  const lines = fleetLines(view), busy = lines.some((l) => l.busy)
  const look = React.useCallback(async () => {
    const r = await chat("fleetUpdates")
    setLost(r.status !== 200)
    if (r.status !== 200) return
    // A phone loads the new version's page once the P9 it is signed in to runs it; with something it would lose, it says so and tries again at the next look.
    if (onPhone() && r.body.machines[0].products.p9.version !== first.machines[0].products.p9.version) void lookOver().then(setStays)
    setView(r.body)
  }, [first])
  React.useEffect(() => {
    let over = false, t: ReturnType<typeof setTimeout>
    const next = () => { t = setTimeout(async () => { if (!document.hidden) await look(); if (!over) next() }, busy || lost ? 3000 : 10_000) }
    next()
    return () => { over = true; clearTimeout(t) }
  }, [busy, lost, look])
  const press = async (product: string) => {
    setSent(product); setSaid(null)
    const r = await chat("fleetUpdates", { product })
    if (r.status !== 202) setSaid(r.body?.error === "check-failed" ? "Could not check for the newest version. Try again in a minute." : `Could not start the update (${r.body?.error ?? "HTTP " + r.status}).`)
    else if (r.body.missed?.length) setSaid(`Could not check for the newest ${lines.filter((l) => r.body.missed.includes(l.id)).map((l) => l.name).join(" or ")}, so that was not started.`)
    await look()
    setSent(null)
  }
  return (
    <div data-slot="updates-list" className="flex flex-col divide-y divide-border">
      <div className="flex items-center gap-3 pb-2">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">Update works on all your linked machines. Running chats finish their turn first.</span>
        {lines.some((l) => l.need) && <Button size="sm" disabled={!lines.some((l) => l.need && !l.locked) || !!sent} onClick={() => press("all")}>Update all</Button>}
      </div>
      {(said || lost) && <p role="alert" className="py-2 text-xs text-destructive">{said ?? "No answer from P9 right now. It may be restarting; this keeps checking."}</p>}
      {stays && <Updated self lost={stays} then="Reload to use the new version" />}
      {away && <DesktopUpdate title="P9 on this computer" />}
      {lines.map((l) => (
        <div key={l.id} data-slot="fleet-product" data-product={l.id}>
          <Row title={l.name} note={l.note} bad={l.bad}>
            {l.done ? <UpToDate /> : l.action && <Button variant="outline" size="sm" aria-label={`${l.action} ${l.name}`} disabled={l.locked || !!sent} onClick={() => press(l.id)}>{l.action}</Button>}
          </Row>
          {l.rows.length > 0 && <ul className="mb-2 flex flex-col gap-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs">
            {l.rows.map((r: { id: string; name: string; text: string; tone: string; retry?: boolean }) => (
              <li key={r.id} data-slot="fleet-machine" className="flex min-h-6 items-center gap-2">
                <span className="w-2/5 shrink-0 truncate" title={r.name}>{r.name}</span>
                <span className={"min-w-0 flex-1 " + TONE[r.tone]}>{r.text}</span>
                {r.retry && <Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={l.locked || !!sent} onClick={() => press(l.id)}>Try again</Button>}
              </li>
            ))}
          </ul>}
        </div>
      ))}
    </div>
  )
}

// Linked machines have one list for all of them; a machine on its own, or a P9 too old to know, keeps its own rows.
export function UpdatesList() {
  const [fleet, setFleet] = React.useState<Fleet | null | undefined>(undefined)
  React.useEffect(() => { void chat("fleetUpdates").then((r) => setFleet(r.status === 200 && r.body?.machines?.length > 1 ? r.body : null)) }, [])
  if (fleet) return <FleetList first={fleet} />
  return fleet === null ? <OwnList /> : <Row title="Updates" note="Checking for updates…">{null}</Row>
}

function OwnList() {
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

// Anchored on the footer's Updates button (the phone drawer's too); a click on that button toggles it.
export default function Updates({ openLink, close }: { openLink: (href: string) => void; close: () => void }) {
  const [news, setNews] = React.useState<News | null>(null)
  const [anchor] = React.useState(() => document.querySelector('[data-slot="sidebar-footer-updates"]'))
  // The notes ship with the page, so they are this version's and need no internet. A copy run from source (-beta.0) has no release of its own.
  const read = () => import("../whats-new.mjs").then(({ WHATS_NEW: { version, changes } }) => setNews({ version, changes, link: version.endsWith("-beta.0") ? RELEASES : `${RELEASES}/tag/v${version}` }), () => setNews({ link: RELEASES, changes: [] }))
  if (news) return <WhatsNew news={news} openLink={openLink} close={() => setNews(null)} />
  return (
    <Popover open onOpenChange={(o, d) => { if (!o && !(d?.event?.target instanceof Node && anchor?.contains(d.event.target))) close() }}>
      <PopoverContent anchor={anchor} side="top" align="start" data-slot="updates" className="max-h-[calc(100dvh-6rem)] w-[min(24rem,calc(100vw-1rem))] overflow-y-auto">
        <div className="flex items-baseline justify-between gap-3">
          <PopoverTitle>Updates</PopoverTitle>
          <Button variant="link" className="h-auto p-0 text-xs" onClick={read}>What's new</Button>
        </div>
        <UpdatesList />
      </PopoverContent>
    </Popover>
  )
}

const RELEASES = "https://github.com/JudgeBreddd/P9/releases"
// from: the version before, only right after an update. version: missing when the notes could not be read.
export type News = { version?: string; from?: string | null; link: string; ping?: boolean; changes: string[] }

// What's new: once after an update (NextApp mounts it while there is news), and from the Updates popover at any time.
// ping: the usage ping, asked here once and ticked; closing keeps it on.
export function WhatsNew({ news, openLink, close }: { news: News; openLink: (href: string) => void; close: () => void }) {
  const [ping, setPing] = React.useState(true), updated = news.from !== undefined
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent data-slot="whats-new" showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
        <DialogTitle>{updated ? "Updated to" : "What's new in"} {news.version ?? "P9"}</DialogTitle>
        <DialogDescription render={<div />} className="min-h-0 overflow-y-auto text-sm text-foreground">
          {updated ? <p>P9 went from {news.from || "an earlier version"} to {news.version}.{news.changes.length ? " What changed:" : ""}</p>
            : !news.changes.length && <p>{news.version ? "This version has no notes." : "The notes could not be read."}</p>}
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
