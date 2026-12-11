// Sprint Setup on /next (the old screen's Setup page in projects-view.mjs, with sprint-view.mjs's Roles rows): a sprint not
// started yet. Its roles (who runs each, its mode and what it owns, written to roles.json as the lead's tools write it), the
// scripts Start approves, the user's standing-merge switch and Start sprint. SprintControls is the switch with Pause or
// Resume, also on a started sprint's page (sprint-page.tsx). The plan, rules and role files stay on the old screen for now.
// The words are sprint-scripts-rules.mjs's and sprint-view-rules.mjs's, shared with the old screen. NextApp loads it lazily;
// the desktop only, as the daemon serves these routes to the desktop alone.
import * as React from "react"
import { ChevronLeftIcon, PlusIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Pick, type Runners } from "./settings"
import { say } from "./say"
import { liveCall } from "../live-call.mjs"
import { modes, LOOSE, profileModel, runnerChoices } from "../helpers.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { APPROVED, HOOKS_MOVED, KEY_SAID, ROLES_CHANGED, SETUP_ABOUT, UNREAD, pauseWords, rolesOf, scriptLine, scriptsAsk, startLabel, startText, startTitle, workerKey } from "../sprint-scripts-rules.mjs"
import { MERGE_LABEL, MERGE_TITLE, isWorker, roleAbout, rolesWhy } from "../sprint-view-rules.mjs"

type File = { name: string; text: string; hash: string; unseen?: string }
export type Sprint = { lead: string; title: string; prep: boolean; paused?: boolean; merge?: boolean; started?: { at: number; scripts?: Script[] }; closed?: unknown; files: File[] }
type Script = { name: string; command: string; point: string; blocking?: boolean; every?: number }
type Role = { key: string; provider?: string; model?: string; effort?: string; mode?: string; owns?: string }
type Answer = { status?: number; body?: any }

const p9 = () => (window as any).p9
// Writes carry an operation ID and are asked again under it when unsure (live-call.mjs), as the old screen's calls.
const call = (action: string, body: object): Promise<Answer> =>
  liveCall((a: string, b: object) => p9().chat(a, b), action, body).then((x: { r: Answer }) => x.r, () => ({}))
const why = (r: Answer) => r.body?.detail || r.body?.error || r.status || "no answer"
const heading = (text: string) => <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{text}</h3>
const READ_MS = 5000

// The standing-merge switch (SECURITY.md § Standing merge: only the user's desktop page sets it) and Pause or Resume.
// after: reads the sprint again, so what shows is what P9 kept.
export function SprintControls({ sp, after }: { sp: Sprint; after: () => Promise<unknown> }) {
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState("")
  if (sp.closed) return null
  const press = async (go: () => Promise<Answer>) => {
    if (busy) return
    setBusy(true); setSaid("")
    const r = await go()
    await after(); setBusy(false)
    if (r.status !== 200) setSaid("Not done: " + why(r))
  }
  const sprint = sp.lead, [label, title] = pauseWords(sp)
  return (
    <span data-slot="sprint-controls" className="flex flex-wrap items-center gap-2">
      <label data-slot="sprint-merge" title={MERGE_TITLE} className="flex items-center gap-2 text-sm">
        <Checkbox checked={!!sp.merge} disabled={busy} onCheckedChange={(on) => press(() => call("standingMerge", { sprint, on: !!on }))} />
        {MERGE_LABEL}
      </label>
      {!sp.prep && <Button type="button" variant="outline" size="sm" data-slot="sprint-pause" disabled={busy} title={title}
        onClick={() => press(() => sp.paused ? call("resumeSprint", { sprint }) : call("pauseSprint", { sprint }))}>{label}</Button>}
      {said && <span role="alert" className="text-xs text-destructive">{said}</span>}
    </span>
  )
}

export default function SprintSetup({ project, name, lead, read, runners, onBack, onStarted, onScripts, onFiles }: {
  project: string // the project's id
  name: string // the project's name, for the way back
  lead: string
  read: (id: string) => Promise<{ status?: number; body?: { project?: { sprints?: Sprint[] } } }>
  runners: () => Runners
  onBack: () => void
  onStarted: () => void // the sprint is started (here or elsewhere): its Sprint page takes this place
  onScripts?: () => void
  onFiles?: () => void // the old screen, for its files; missing where there is none to switch to
}) {
  const [sp, setSp] = React.useState<Sprint | null>(null)
  const [err, setErr] = React.useState("")
  const [said, setSaid] = React.useState({ text: "", bad: false })
  const [starting, setStarting] = React.useState(false)
  const [newKey, setNewKey] = React.useState("")
  const now = React.useRef<Sprint | null>(null)
  const open = React.useRef(true)
  React.useEffect(() => () => { open.current = false }, [])

  // ponytail: a roles.json read mid-write shows "does not read" until the next 5 s read; the old page retries every half second.
  const reread = React.useCallback(async () => {
    const r = await read(project).catch(() => ({} as Answer))
    if (!open.current) return
    const got = r.status === 200 ? r.body?.project?.sprints?.find((x: Sprint) => x.lead === lead) : undefined
    if (got) { now.current = got; setSp(got); setErr("") } else setErr(r.status === 200 ? "the sprint is gone" : why(r))
  }, [read, project, lead])
  React.useEffect(() => {
    void reread()
    const t = setInterval(() => void reread(), READ_MS)
    return () => clearInterval(t)
  }, [reread])
  React.useEffect(() => { if (sp && !sp.prep) onStarted() }, [sp, onStarted])

  // A role change rewrites roles.json (its other fields kept), one save after another, each on the file the one before it
  // wrote. A change returning false changes nothing. Refused (the lead or an agent wrote it meanwhile): the rows read it again.
  const saving = React.useRef<Promise<unknown>>(Promise.resolve())
  const saveRoles = (change: (rs: Role[]) => boolean | void) => { saving.current = saving.current.then(async () => {
    const f = now.current?.files.find((x) => x.name === "roles.json")
    let doc: { roles?: Role[] }; try { doc = JSON.parse(f?.text ?? "") } catch { return }
    if (!f || !Array.isArray(doc?.roles) || change(doc.roles) === false) return
    const r = await call("sprintFile", { id: project, lead, name: "roles.json", text: JSON.stringify(doc, null, 2) + "\n", hash: f.hash })
    if (r.status === 200 && r.body?.files && now.current && open.current) { now.current = { ...now.current, files: r.body.files }; setSp(now.current); setSaid({ text: "", bad: false }) }
    else { setSaid({ text: r.status === 409 ? ROLES_CHANGED : "Not saved: " + why(r), bad: true }); await reread() }
  }) }
  const setRole = (key: string, apply: (r: Role) => boolean | void) => saveRoles((rs) => { const r = rs.find((y) => y.key === key); return r ? apply(r) : false })
  const addWorker = () => {
    const key = newKey.trim()
    if (!workerKey(key)) return setSaid({ text: KEY_SAID, bad: true })
    if (roles?.some((r) => r.key === key)) return setSaid({ text: `There is a role named ${key} already.`, bad: true })
    setNewKey(""); saveRoles((rs) => { if (rs.some((r) => r.key === key)) return false; rs.push({ key, provider: "", model: "", effort: "" }) })
  }
  // Start approves the scripts drawn with its button: P9 refuses the press when hooks.json changed since.
  const start = async () => {
    if (!sp || starting) return
    const hooks = sp.files.find((f) => f.name === "hooks.json")?.hash ?? ""
    setStarting(true); setSaid({ text: "", bad: false })
    await saving.current
    const r = await call("startSprint", { sprint: lead, ...(hooks && { hooks }) })
    const text = r.body?.error === "hooks-changed" ? HOOKS_MOVED : startText(r)
    say({ kind: "Sprint", txt: text, level: r.status === 200 ? "ok" : "warn" }, true)
    if (!open.current) return
    setStarting(false); setSaid({ text, bad: r.status !== 200 })
    await reread()
  }

  const roles = sp && rolesOf(sp) as Role[] | null
  const { agents, profiles } = runners()
  const nameOf = (a: string) => agents.find((x) => x.id === a)?.name ?? a
  const providers: [string, string][] = [["", "Not set"], ...agents.map((x) => [x.id, x.name] as [string, string]), ...profiles.map((p) => ["profile:" + p.id, p.name] as [string, string])]
  const asks = sp ? scriptsAsk(sp) as { file: Script[] | null; ok: Script[]; pending: string; rows: Script[] } : null
  const unseen = sp?.files.filter((f) => f.unseen).length ?? 0
  const roleRow = (r: Role) => {
    const w = { agent: String(r.provider ?? ""), model: String(r.model ?? ""), effort: String(r.effort ?? "") }
    const { a, models, efforts, empty } = runnerChoices({ profiles, lastModels, lastPickers, pickerKind }, w) as { a: string; models: [string, string][]; efforts: [string, string][]; empty: boolean }
    const mode = String(r.mode ?? ""), ms: string[] = (modes as Record<string, string[]>)[a] ?? []
    return (
      <li key={r.key} data-slot="sprint-role" data-role={r.key} className="flex flex-col gap-2 rounded-md border border-border p-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex min-w-0 flex-1 basis-48 flex-col">
            <b className="font-mono text-sm">{r.key}</b>
            <span className="text-xs text-muted-foreground">{roleAbout(r.key)}{empty ? `. Start one ${nameOf(a)} chat first: its models and efforts are listed here after that.` : ""}</span>
          </span>
          <Pick label={`${r.key} provider`} value={w.agent} choices={providers} off={false}
            change={(v) => setRole(r.key, (x) => { Object.assign(x, { provider: v, model: profileModel({ profiles }, v), effort: "" }); delete x.mode })} />
          {w.agent && <Pick label={`${r.key} model`} value={w.model} choices={models} off={false} change={(v) => setRole(r.key, (x) => { x.model = v })} />}
          {w.agent && <Pick label={`${r.key} effort`} value={w.effort} choices={efforts} off={false} change={(v) => setRole(r.key, (x) => { x.effort = v })} />}
          {isWorker(r.key) && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove the role ${r.key}`} title={`Remove the role ${r.key}`}
            onClick={() => saveRoles((rs) => { const i = rs.findIndex((y) => y.key === r.key); if (i < 0) return false; rs.splice(i, 1) })}><XIcon /></Button>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex min-w-0 flex-1 items-center gap-2">Owns
            {/* Saved on leaving the box or Enter, as the old screen; emptied removes it. Drawn again only when this role's stored value changes, so a save elsewhere leaves a box being typed in alone. */}
            <Input key={String(r.owns ?? "")} aria-label={`${r.key} owns`} defaultValue={String(r.owns ?? "")} maxLength={500} spellCheck={false} autoComplete="off" placeholder="for example: the window, Settings"
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }}
              onBlur={(e) => { const v = e.target.value.trim(); setRole(r.key, (x) => { if ((x.owns ?? "") === v) return false; if (v) x.owns = v; else delete x.owns }) }} />
          </label>
          {w.agent && <span title={(LOOSE as Record<string, string>)[mode]} className="flex items-center gap-2">Mode
            <Pick label={`${r.key} mode`} value={mode} choices={[["", "Not set"], ...ms.map((m) => [m, m] as [string, string])]} off={false} change={(v) => setRole(r.key, (x) => { if (v) x.mode = v; else delete x.mode })} />
          </span>}
        </div>
      </li>
    )
  }
  const scriptRows = (rows: Script[]) => <ul className="flex flex-col gap-0.5">{rows.map((s) => <li key={s.name} className="font-mono text-xs break-all">{scriptLine(s)}</li>)}</ul>

  return (
    <div data-slot="sprint-setup" className="mt-6 flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <Button type="button" variant="ghost" size="xs" className="-ml-2 text-muted-foreground" title="Back to the project's page" onClick={onBack}><ChevronLeftIcon /> {name}</Button>
          <h1 className="truncate text-lg font-medium text-foreground">Sprint Setup{sp ? ": " + sp.title : ""}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{SETUP_ABOUT}</p>
        </div>
        {onScripts && <Button type="button" variant="ghost" size="sm" title="This sprint's scripts and your library: make one, remove one, keep one for other sprints, run an approved one." onClick={onScripts}>Sprint scripts</Button>}
        {onFiles && <Button type="button" variant="ghost" size="sm" title="Its plan, its rules and each role's files, and the marks on files an agent wrote: on the old screen for now. P9 restarts; running chats carry on." onClick={onFiles}>Files on the old screen</Button>}
      </div>

      {err && <p role="alert" className="text-sm text-destructive">{sp ? "Not read again: " : "Not read: "}{err}.</p>}
      {!sp ? (!err && <p role="status" className="text-sm text-muted-foreground">Reading the sprint…</p>) : <>
        <section aria-label="Start" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" size="sm" data-slot="sprint-start" disabled={starting} title={startTitle(sp)} onClick={start}>{startLabel(sp, starting)}</Button>
            <SprintControls sp={sp} after={reread} />
          </div>
          {said.text && <p role={said.bad ? "alert" : "status"} data-slot="setup-said" className={"text-xs " + (said.bad ? "text-destructive" : "text-muted-foreground")}>{said.text}</p>}
          {asks!.ok.length > 0 && <div className="text-xs text-muted-foreground">{APPROVED}{scriptRows(asks!.ok)}</div>}
          {asks!.file === null ? <p role="alert" data-slot="setup-scripts" className="text-xs text-destructive">{UNREAD}</p>
            : asks!.pending && <div data-slot="setup-scripts" className="text-xs text-muted-foreground">{asks!.pending}{scriptRows(asks!.rows)}</div>}
          {unseen > 0 && <p className="text-xs text-muted-foreground">{unseen === 1 ? "One file an agent wrote is" : `${unseen} files an agent wrote are`} not marked seen yet. Read {unseen === 1 ? "it" : "them"} with Files on the old screen before you start.</p>}
        </section>

        <section aria-label="Roles" className="flex flex-col gap-2">
          {heading("Roles")}
          {!roles ? <p role="status" data-slot="roles-bad" className="text-sm">roles.json does not read: <span className="font-mono">{rolesWhy(sp)}</span>. Fix it in its file on the old screen; the rows show again when it reads.</p> : <>
            <ul className="flex flex-col gap-2">{roles.map(roleRow)}</ul>
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); addWorker() }}>
              <Input aria-label="New worker's name" className="max-w-64 font-mono" value={newKey} maxLength={64} spellCheck={false} autoComplete="off" placeholder="worker name, for example docs" onChange={(e) => setNewKey(e.target.value)} />
              <Button type="submit" variant="ghost" size="sm"><PlusIcon /> Add worker</Button>
            </form>
          </>}
        </section>
      </>}
    </div>
  )
}
