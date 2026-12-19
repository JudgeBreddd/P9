// Sprint Setup on /next (the old screen's Setup page in projects-view.mjs, with sprint-view.mjs's Roles rows and marks): a
// sprint not started yet, or one started (Start again) or closed (its files, read only). Its roles (who runs each, its mode
// and what it owns, written to roles.json as the lead's tools write it), the files an agent wrote that the user has not
// marked seen, the scripts Start approves, the user's standing-merge switch, Start, and every sprint file opened in the
// Files panel's editor (files.tsx FileEditor). SprintControls is the switch with Pause or Resume, also on a started
// sprint's page (sprint-page.tsx). The words are sprint-scripts-rules.mjs's and sprint-view-rules.mjs's, shared with the
// old screen. NextApp loads it lazily; the desktop only, as the daemon serves these routes to the desktop alone.
import * as React from "react"
import { ChevronLeftIcon, FileTextIcon, PlusIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Pick, type Runners } from "./settings"
import { FileEditor, drafted, type Files } from "./files"
import { say } from "./say"
import { liveCall } from "../live-call.mjs"
import { modes, LOOSE, profileModel, runnerChoices } from "../helpers.mjs"
import { lastModels, lastPickers, pickerKind } from "../model-lists.mjs"
import { APPROVED, HOOKS_MOVED, KEY_SAID, ROLES_CHANGED, SETUP_ABOUT, UNREAD, fileNote, pauseWords, readOnlyFile, rolesOf, scriptLine, scriptsAsk, setupFiles, startLabel, startText, startTitle, startedLine, workerKey } from "../sprint-scripts-rules.mjs"
import { MERGE_LABEL, MERGE_TITLE, isWorker, roleAbout, rolesWhy } from "../sprint-view-rules.mjs"

type File = { name: string; text: string; hash: string; unseen?: string; unmade?: boolean }
export type Sprint = { lead: string; title: string; prep: boolean; paused?: boolean; merge?: boolean; started?: { at: number; by?: string; plan?: string; scripts?: Script[] }; closed?: unknown; files: File[] }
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
// A roles.json read between an outside writer's truncate and its write: read again this often, this many times (the old page's).
const TORN_MS = 500, TORN_TRIES = 10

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

export default function SprintSetup({ project, name, lead, read, runners, titleOf, onBack, onStarted, onScripts }: {
  project: string // the project's id
  name: string // where Back goes (the project's name, or its Sprint View)
  lead: string
  read: (id: string) => Promise<{ status?: number; body?: { project?: { sprints?: Sprint[] } } }>
  runners: () => Runners
  titleOf: (id: string) => string | undefined // a chat's title, for who pressed Start
  onBack: () => void
  onStarted?: () => void // opened before Start: once started (here or elsewhere) its Sprint page takes this place. Missing when opened on a started sprint, for Start again
  onScripts?: () => void
}) {
  const [sp, setSp] = React.useState<Sprint | null>(null)
  const [err, setErr] = React.useState("")
  const [said, setSaid] = React.useState({ text: "", bad: false })
  const [starting, setStarting] = React.useState(false)
  const [newKey, setNewKey] = React.useState("")
  const [editing, setEditing] = React.useState<string | null>(null)
  const [marks, setMarks] = React.useState<Record<string, string>>({}) // a Seen press's refusal, by file
  const now = React.useRef<Sprint | null>(null)
  const open = React.useRef(true)
  const torn = React.useRef(0), retry = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined), again = React.useRef(() => {})
  React.useEffect(() => () => { open.current = false; clearTimeout(retry.current) }, [])

  // What a read or a save answered becomes the page. A roles.json read between an outside writer's truncate and its write
  // comes back empty or cut short: the last good one is kept (its hash too, so a pick made meanwhile is refused as changed)
  // and the sprint is read again every half second until it parses; still bad after 10 reads, it is the file as written.
  // mine: the answer to this page's own save, taken as it is (a roles.json the user saved broken shows as broken).
  const adopt = React.useCallback((got: Sprint, mine = false) => {
    const was = now.current
    if (!mine && was && rolesOf(got) === null && rolesOf(was) !== null && torn.current < TORN_TRIES) {
      const good = was.files.find((f) => f.name === "roles.json")!
      got = { ...got, files: got.files.some((f) => f.name === "roles.json") ? got.files.map((f) => (f.name === "roles.json" ? good : f)) : [...got.files, good] }
      torn.current++
      retry.current ??= setTimeout(() => { retry.current = undefined; again.current() }, TORN_MS)
    } else torn.current = 0
    now.current = got; setSp(got)
  }, [])
  // A read sent before a later read or a save was answered is dropped, so the page never goes back to older files.
  const sent = React.useRef(0), taken = React.useRef(0)
  const reread = React.useCallback(async () => {
    const n = ++sent.current
    const r = await read(project).catch(() => ({} as Answer))
    if (!open.current || n <= taken.current) return
    taken.current = n
    const got = r.status === 200 ? r.body?.project?.sprints?.find((x: Sprint) => x.lead === lead) : undefined
    if (got) { adopt(got); setErr("") } else setErr(r.status === 200 ? "the sprint is gone" : why(r))
  }, [read, project, lead, adopt])
  again.current = () => void reread()
  React.useEffect(() => {
    void reread()
    const t = setInterval(() => void reread(), READ_MS)
    return () => clearInterval(t)
  }, [reread])
  // Not while a file is open in the editor: that would close it on text typed and not saved yet; it goes once the editor closes.
  React.useEffect(() => { if (sp && !sp.prep && !editing) onStarted?.() }, [sp, onStarted, editing])
  const takeFiles = (files: File[]) => { if (now.current && open.current) { taken.current = sent.current; adopt({ ...now.current, files }, true) } }

  // Every sprint file opens in the Files panel's editor: read from the last read, saved with P9's hash check (hash '' makes
  // one not written yet, or one deleted since). A file changed meanwhile comes back as the editor's changed-on-disk choice.
  const place = "sprint:" + lead
  const files = React.useMemo<Files>(() => {
    const find = (n: string) => now.current ? (setupFiles(now.current) as File[]).find((f) => f.name === n) : undefined
    return {
      place,
      readOnly: (n) => !now.current || readOnlyFile(now.current, n),
      list: async () => ({ entries: [] }),
      image: async () => ({ error: "not-an-image" }),
      read: async (n) => { const f = find(n); return f ? { content: f.text, hash: f.hash } : { error: "deleted in P9 since" } },
      save: async (n, hash, text) => {
        const r = await call("sprintFile", { id: project, lead, name: n, text, hash })
        const got: File[] | undefined = Array.isArray(r.body?.files) ? r.body.files : undefined
        if (got) takeFiles(got)
        const f = got?.find((x) => x.name === n)
        if (r.status === 200 && f) return { hash: f.hash }
        if (r.status === 409 && got) return { conflict: { diskContent: f?.text ?? "", diskHash: f?.hash ?? "" } }
        return { error: String(why(r)) }
      },
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the page through its refs
  }, [project, lead])
  // The user's Seen on a file an agent wrote: P9 refuses it when the file changed since the text this page has.
  const seen = async (f: File) => {
    const r = await call("sprintSeen", { sprint: lead, name: f.name, hash: f.hash })
    if (!open.current) return
    if (Array.isArray(r.body?.files)) takeFiles(r.body.files)
    setMarks((m) => ({ ...m, [f.name]: r.status === 200 ? "" : r.status === 409 ? "Changed since: look again" : "Not saved: try again" }))
  }

  // A role change rewrites roles.json (its other fields kept), one save after another, each on the file the one before it
  // wrote. A change returning false changes nothing. Refused (the lead or an agent wrote it meanwhile): the rows read it again.
  const saving = React.useRef<Promise<unknown>>(Promise.resolve())
  const saveRoles = (change: (rs: Role[]) => boolean | void) => { saving.current = saving.current.then(async () => {
    const f = now.current?.files.find((x) => x.name === "roles.json")
    let doc: { roles?: Role[] }; try { doc = JSON.parse(f?.text ?? "") } catch { return }
    if (!f || !Array.isArray(doc?.roles) || change(doc.roles) === false) return
    const r = await call("sprintFile", { id: project, lead, name: "roles.json", text: JSON.stringify(doc, null, 2) + "\n", hash: f.hash })
    if (r.status === 200 && r.body?.files && now.current && open.current) { takeFiles(r.body.files); setSaid({ text: "", bad: false }) }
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
  const unseen = sp?.closed ? [] : sp?.files.filter((f) => f.unseen) ?? []
  // A started sprint with no roles.json has no Roles rows (it was started from a chat, not from Setup).
  const showRoles = sp && !sp.closed && (sp.prep || sp.files.some((f) => f.name === "roles.json"))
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
          <Button type="button" variant="ghost" size="xs" className="-ml-2 text-muted-foreground" title={"Back to " + name} onClick={onBack}><ChevronLeftIcon /> {name}</Button>
          <h1 className="truncate text-lg font-medium text-foreground">Sprint Setup{sp ? ": " + sp.title : ""}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{SETUP_ABOUT}</p>
        </div>
        {onScripts && !sp?.closed && <Button type="button" variant="ghost" size="sm" title="This sprint's scripts and your library: make one, remove one, keep one for other sprints, run an approved one." onClick={onScripts}>Sprint scripts</Button>}
      </div>

      {err && <p role="alert" className="text-sm text-destructive">{sp ? "Not read again: " : "Not read: "}{err}.</p>}
      {!sp ? (!err && <p role="status" className="text-sm text-muted-foreground">Reading the sprint…</p>) : <>
        {!sp.closed && <section aria-label="Start" className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" size="sm" data-slot="sprint-start" disabled={starting} title={startTitle(sp)} onClick={start}>{startLabel(sp, starting)}</Button>
            <SprintControls sp={sp} after={reread} />
          </div>
          {sp.started?.plan && <p data-slot="sprint-started" title={sp.started.plan} className="text-xs text-muted-foreground">{startedLine(sp, titleOf)}</p>}
          {said.text && <p role={said.bad ? "alert" : "status"} data-slot="setup-said" className={"text-xs " + (said.bad ? "text-destructive" : "text-muted-foreground")}>{said.text}</p>}
          {asks!.ok.length > 0 && <div className="text-xs text-muted-foreground">{APPROVED}{scriptRows(asks!.ok)}</div>}
          {asks!.file === null ? <p role="alert" data-slot="setup-scripts" className="text-xs text-destructive">{UNREAD}</p>
            : asks!.pending && <div data-slot="setup-scripts" className="text-xs text-muted-foreground">{asks!.pending}{scriptRows(asks!.rows)}</div>}
          {unseen.length > 0 && <div data-slot="sprint-marks" className="flex flex-col gap-1 text-xs">
            <p className="text-muted-foreground">{unseen.length === 1 ? "One file an agent wrote is" : `${unseen.length} files an agent wrote are`} not marked seen yet. Open {unseen.length === 1 ? "it" : "each"} to read it, then press Seen.</p>
            <ul className="flex flex-col gap-1">{unseen.map((f) => (
              <li key={f.name} data-sp-mark={f.name} className="flex flex-wrap items-center gap-x-2">
                <Button type="button" variant="link" size="xs" className="h-auto px-0 font-mono" title={"Open " + f.name} onClick={() => setEditing(f.name)}>{f.name}</Button>
                <span>Written by {f.unseen} · not seen</span>
                <Button type="button" variant="outline" size="xs" onClick={() => void seen(f)}>{marks[f.name] || "Seen"}</Button>
              </li>
            ))}</ul>
          </div>}
        </section>}

        {showRoles && <section aria-label="Roles" className="flex flex-col gap-2">
          {heading("Roles")}
          {!roles ? <p role="status" data-slot="roles-bad" className="text-sm">roles.json does not read: <span className="font-mono">{rolesWhy(sp)}</span>. Fix it in its file below; the rows show again when it reads.</p> : <>
            <ul className="flex flex-col gap-2">{roles.map(roleRow)}</ul>
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); addWorker() }}>
              <Input aria-label="New worker's name" className="max-w-64 font-mono" value={newKey} maxLength={64} spellCheck={false} autoComplete="off" placeholder="worker name, for example docs" onChange={(e) => setNewKey(e.target.value)} />
              <Button type="submit" variant="ghost" size="sm"><PlusIcon /> Add worker</Button>
            </form>
          </>}
        </section>}

        <section aria-label="Files" className="flex flex-col gap-1">
          {heading("Files")}
          <ul className="flex flex-col">{(setupFiles(sp) as File[]).map((f) => {
            const note = fileNote(f, drafted(place, f.name))
            return (
              <li key={f.name}>
                <Button type="button" variant="ghost" data-slot="sprint-file" data-name={f.name} title={"Open " + f.name} className="h-auto w-full justify-start gap-2 px-2 py-1 text-left font-normal" onClick={() => setEditing(f.name)}>
                  <FileTextIcon className="text-muted-foreground" />
                  <span className="shrink-0 font-mono text-sm">{f.name}</span>
                  <span className="min-w-0 truncate text-xs text-muted-foreground" title={note}>{note}</span>
                </Button>
              </li>
            )
          })}</ul>
        </section>
      </>}
      <FileEditor files={files} name={editing} onClose={() => setEditing(null)} />
    </div>
  )
}
