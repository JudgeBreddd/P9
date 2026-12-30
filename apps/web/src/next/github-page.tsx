import * as React from "react"
import { ChevronDown, CircleCheck, CircleMinus, CircleX, Clock, ListFilter, LoaderCircle, MessageSquare } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import { useBack } from "./new-build"
import GithubReferences, { call, messages, onGithub } from "./github-reference-dialog"
import { NewIssue, type IssueAnswer } from "./github-issue"
import { refStateWord, refTone } from "./github-ref-state.mjs"
import { RefSymbol } from "./github-refs-store"
import { checksWord, mainWords, NOBODY, OLD_MS, pick, reposOf, rowsOf, sorted, span } from "./github-rows.mjs"

type Label = { name: string; color: string | null; needs: boolean }
type Item = {
  number: number; title: string; author: string; bot: boolean; opened: string; updated: string; labels: Label[]; assignees: string[]
  repo: string; needs: boolean
  draft?: boolean; branch?: string; checks?: string | null; mergeable?: string; additions?: number; deletions?: number; comments?: number; wakeStopped?: boolean
  chat: { id: string; title: string; state: string } | null; stalled: string | null
}
type Opened = Pick<Item, "repo" | "number"> & Partial<Item>
type Data = { age?: number; problem?: string; me: string; totals: { pulls: number; issues: number }; main: object | null; pulls: Item[]; issues: Item[] }
type Reading = { data?: Data; at?: number; error?: string; id?: string } // id: the project that answered
type Kind = "pulls" | "issues"
type Show = "needs" | "stalled" | "all"
type Project = { id: string; github?: { repo: string }; needsLabel?: string }
type Chat = { id: string; title: string; projectId?: string | null; usedAt?: number; archived?: boolean }

const SORTS: [string, string][] = [["ready", "Ready to merge"], ["age", "Oldest"], ["updated", "Last changed"], ["repo", "Repository"]]
const READ_MS = 60_000
const KEPT = "p9-next-github" // the list, the view and the order last used
const kept = (): { kind: Kind; show: Show; sort: string } => {
  let k: any = {}
  try { k = JSON.parse(localStorage.getItem(KEPT) ?? "{}") ?? {} } catch { /* as if none */ }
  return { kind: k.kind === "issues" ? "issues" : "pulls", show: ["stalled", "all"].includes(k.show) ? k.show : k.all === true && !k.show ? "all" : "needs", sort: SORTS.some(([id]) => id === k.sort) ? k.sort : "ready" }
}
const NONE = { author: "", label: "", assignee: "", checks: "", draft: "" }
const MARK = { passed: [CircleCheck, "text-(--status-green)"], failing: [CircleX, "text-(--status-red)"], running: [LoaderCircle, "text-(--status-amber)"], waiting: [Clock, "text-muted-foreground"], none: [CircleMinus, "text-muted-foreground"] } as const satisfies Record<string, readonly [unknown, string]>
const TONE: Record<string, string> = { green: "bg-(--status-green)", red: "bg-(--status-red)" }
const values = (rows: Item[], of: (x: Item) => string[]) => [...new Set(rows.flatMap(of))].filter(Boolean).sort((a, b) => a.localeCompare(b))
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2 text-xs text-muted-foreground">
      {label}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="min-w-0 justify-between pointer-coarse:h-9" />}>
          <span className="sr-only">{label}: </span><span className="truncate">{options.find(([v]) => v === value)?.[1] ?? "Any"}</span><ChevronDown aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-72 min-w-44 overflow-y-auto">
          <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as string)}>
            {[["", "Any"], ...options].map(([v, words]) => <DropdownMenuRadioItem key={v} value={v} closeOnClick>{words}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function Row({ x, now, many, onOpen, onChat }: { x: Item; now: number; many: boolean; onOpen: (carryOn?: boolean) => void; onChat: (id: string) => void }) {
  const { chat } = x, age = now - Date.parse(x.opened), word = checksWord(x.checks), [Icon, tone] = MARK[word as keyof typeof MARK]
  const refItem = { kind: x.checks !== undefined ? "pull" : "issue", state: "OPEN", draft: x.draft, checks: x.checks, mergeable: x.mergeable }
  const prTone = refTone(refItem, true), prState = refStateWord(refItem)
  return (
    <li data-row={`${x.repo}#${x.number}`} className="relative flex gap-2.5 px-2 py-2.5 hover:bg-muted/40">
      {x.checks !== undefined && <Icon role="img" aria-label={`Checks: ${word}`} className={cn("mt-0.5 size-4 shrink-0", tone)} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {/* The whole row opens the view; the chat's button sits above it. */}
          <Button type="button" variant="ghost" onClick={() => onOpen()} className="h-auto min-w-0 shrink justify-start border-0 p-0 text-left break-words whitespace-normal text-foreground after:absolute after:inset-0 after:rounded-lg hover:bg-transparent focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-ring active:translate-none! dark:hover:bg-transparent">{x.title}</Button>
          {x.labels.map((l) => (
            <span key={l.name} className={cn("inline-flex max-w-44 items-center gap-1 rounded-full border px-1.5 text-xs", l.needs ? "border-(--status-amber-line) bg-(--status-amber-bg) text-(--status-amber)" : "border-border text-muted-foreground")}>
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground" style={l.color ? { background: `#${l.color}` } : undefined} />
              <span className="truncate">{l.name}</span>
            </span>
          ))}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1"><RefSymbol item={refItem} inList className="size-3" /><span data-pr-tone={prTone} aria-label={`#${x.number} (${prState})`} className="font-medium tabular-nums">#{x.number}</span>{many && ` ${x.repo.split("/").pop()}`}</span>
          <span>{x.author || "deleted account"}</span>
          {x.draft && <span>Draft</span>}
          {x.mergeable === "CONFLICTING" && <span>Conflicts</span>}
          {x.wakeStopped && <span className="text-(--status-amber)">P9 stopped waking its chat</span>}
          {!!x.comments && <span>{count(x.comments, "comment")}</span>}
          {!!x.assignees.length && <span>Assigned to {x.assignees.join(", ")}</span>}
          <span>Changed {span(now - Date.parse(x.updated))} ago</span>
          {chat && (
            <Button type="button" variant="ghost" size="xs" onClick={() => onChat(chat.id)} title={`Open the chat: ${chat.title}`}
              className="relative z-10 -mx-1.5 h-5 max-w-full min-w-0 shrink px-1.5 font-normal text-foreground pointer-coarse:h-8">
              <MessageSquare aria-hidden="true" /><span className="truncate">{chat.title}</span><span className="shrink-0 text-muted-foreground">{chat.state}</span>
            </Button>
          )}
        </div>
        {x.stalled && (
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-(--status-amber)">
            <span>{x.stalled}</span>
            <Button type="button" variant="outline" size="xs" onClick={() => onOpen(true)} className="relative z-10 text-foreground pointer-coarse:h-8">{chat ? "Continue…" : "Start a chat…"}</Button>
          </div>
        )}
      </div>
      <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        <div title={`Opened ${new Date(x.opened).toLocaleString()}`} className={cn("text-sm", age > OLD_MS && x.checks !== undefined && "text-(--status-amber)")}><span className="sr-only">Open </span>{span(age)}</div>
        {x.additions !== undefined && <div className="mt-1"><span className="text-(--status-green)">+{x.additions}</span> <span className="text-(--status-red)">−{x.deletions}</span></div>}
      </div>
    </li>
  )
}

// GitHub: the open pull requests and issues of every repository a project links. A row opens the view a #N in a chat
// opens (github-reference-dialog.tsx), which is where everything is done to one.
export default function GithubPage({ projects, chats, store, openLink, Markdown, onChat, onIssue, onClose }: {
  projects: Project[]; chats: Chat[]; store: any
  openLink: (url: string) => void; Markdown: React.ComponentProps<typeof GithubReferences>["Markdown"]; onChat: (id: string) => void; onIssue: (chat: string, n: number) => void; onClose: () => void
}) {
  const repos = reposOf(projects), key = repos.map((r) => r.id + " " + r.repo).join("\n")
  const [reads, setReads] = React.useState<Record<string, Reading>>({})
  const [busy, setBusy] = React.useState(false)
  const [now, setNow] = React.useState(() => Date.now())
  const [view, setView] = React.useState(kept)
  const [q, setQ] = React.useState("")
  const [picked, setOnly] = React.useState("")
  const only = repos.some((r) => r.repo === picked) ? picked : "" // one unlinked since is no filter
  const [filters, setFilters] = React.useState(NONE)
  const [open, setOpen] = useBack<{ n: number; chat: string; project: string | null; at: number; carryOn: boolean } | null>("github-open", null)
  const [making, setMaking] = React.useState(false)
  const change = (part: Partial<ReturnType<typeof kept>>) => setView((v) => {
    const next = { ...v, ...part }
    try { localStorage.setItem(KEPT, JSON.stringify(next)) } catch { /* used until the page closes */ }
    return next
  })

  // Every repository at once, each shown as it answers; the newest read wins, and a failed one keeps the last rows. P9
  // answers with what it keeps, says how old that is and tells when it changed; fresh (Refresh) waits for GitHub.
  const seq = React.useRef(0), last = React.useRef({ at: 0, busy: false })
  const read = React.useCallback(async (fresh = false) => {
    const mine = ++seq.current
    setBusy(fresh || !last.current.at)
    last.current = { at: Date.now(), busy: true }
    await Promise.all(repos.map(async (r) => {
      // A repository two projects link may be on two machines: the next one is asked when the first cannot read it,
      // or has only what it kept. The first answer shows meanwhile, and stays when none is better.
      const ask = { wide: true, ...(fresh && { fresh }) }
      let a = await call("githubPulls", { id: r.id, ...ask }), id = r.id
      const show = () => {
        if (mine !== seq.current) return
        const { status, body } = a, got = body as unknown as Data, now = Date.now(), at = now - (got?.age ?? 0), from = id
        setNow(now)
        setReads((was) => ({ ...was, [r.repo]: status === 200 ? { data: got, at, id: from, error: got.problem } : { ...was[r.repo], error: body?.error ?? "none" } }))
      }
      const good = (x: typeof a) => x.status !== 200 ? 0 : (x.body as unknown as Data)?.problem ? 1 : 2
      for (const next of r.projects.slice(1)) {
        if (good(a) === 2) break
        if (good(a)) show()
        const b = await call("githubPulls", { id: next, ...ask })
        if (good(b) > good(a)) { a = b; id = next }
      }
      show()
    }))
    if (mine === seq.current) { last.current.busy = false; setBusy(false) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    void read()
    const tick = () => {
      if (document.hidden) return
      setNow(Date.now())
      if (!last.current.busy && Date.now() - last.current.at >= READ_MS) void read()
    }
    const t = setInterval(tick, 10_000)
    document.addEventListener("visibilitychange", tick)
    const off = onGithub(() => void read())
    return () => { seq.current++; off(); clearInterval(t); document.removeEventListener("visibilitychange", tick) }
  }, [read])

  // The view reads and works from a chat: the row's own, else the newest of the project that answered, else of
  // another that links the repository, else the project itself.
  const openRow = (x: Opened, carryOn = false) => {
    const r = repos.find((y) => y.repo === x.repo)
    if (!r) return
    const from = reads[r.repo]?.id ?? r.id
    const c = chats.find((y) => y.id === x.chat?.id && !y.archived)
      ?? chats.filter((y) => !y.archived && r.projects.includes(y.projectId ?? "")).sort((a, b) => Number(b.projectId === from) - Number(a.projectId === from) || (b.usedAt ?? 0) - (a.usedAt ?? 0))[0]
    setOpen({ n: x.number, chat: c?.id ?? from, project: c?.projectId ?? from, at: Date.now(), carryOn })
  }
  // Work on PR made a chat: it shows, not this page. A merge: the list is read again.
  const viewStore = Object.assign(Object.create(store), {
    addChat: async (o: object) => { const id = await store.addChat(o); if (id) onChat(id); return id },
    gitPr: () => { store.gitPr?.(); void read() },
  })

  const { kind } = view, pulls = kind === "pulls", sort = pulls || view.sort !== "ready" ? view.sort : "age"
  const inRepo = (rowsOf(repos, reads, kind, chats, now) as Item[]).filter((x) => !only || x.repo === only)
  const mine = !pulls || view.show === "all" ? inRepo : inRepo.filter((x) => view.show === "needs" ? x.needs : x.stalled)
  const { author, label, assignee, checks, draft } = filters
  const used = pulls ? filters : { author, label, assignee }
  const rows = sorted(pick(mine, { q, ...used }), sort) as Item[]
  // The rows are drawn again only when something in them changed, not on every store update (each piece of a reply).
  const many = repos.length > 1
  const open1 = React.useRef(openRow), chat1 = React.useRef(onChat)
  open1.current = openRow; chat1.current = onChat
  const drawn = React.useMemo(() => rows.map((x) => <Row key={`${x.repo}#${x.number}`} x={x} now={now} many={many} onOpen={(carryOn) => open1.current(x, carryOn)} onChat={(id) => chat1.current(id)} />),
    [JSON.stringify(rows), now, many]) // eslint-disable-line react-hooks/exhaustive-deps
  const on = Object.values(used).filter(Boolean).length
  const set = (k: keyof typeof NONE) => (v: string) => setFilters((f) => ({ ...f, [k]: v }))
  // A filter's own value stays on its list when a new read no longer has it.
  const listed = (of: (x: Item) => string[], v: string): [string, string][] => values(inRepo, of).concat(v && v !== NOBODY && !inRepo.some((x) => of(x).includes(v)) ? [v] : []).map((s) => [s, s])
  const oldest = Math.min(...repos.map((r) => reads[r.repo]?.at ?? Infinity))
  const waiting = repos.some((r) => (!only || r.repo === only) && !reads[r.repo])
  const total = (k: Kind) => repos.reduce((n, r) => n + (only && r.repo !== only ? 0 : reads[r.repo]?.data?.totals[k] ?? 0), 0)

  return (
    <div data-slot="footer-page" data-page="github" className="mt-6 rounded-2xl border border-border bg-panel p-5 max-md:p-3">
      <div className="flex items-center gap-1">
        <h1 className="text-sm font-medium text-foreground">GitHub</h1>
        <span role="status" className="min-w-0 flex-1 truncate px-2 text-xs text-muted-foreground">{busy ? "Reading GitHub…" : Number.isFinite(oldest) ? `Read ${span(now - oldest)} ago` : ""}</span>
        {!!repos.length && <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => void read(true)}>Refresh</Button>}
        <Button type="button" variant="ghost" size="xs" onClick={onClose}>Done</Button>
      </div>
      {!repos.length ? (
        <p className="mt-2 max-w-prose text-sm text-muted-foreground">No project has a GitHub repository linked. Open a project’s page, press Link GitHub checkout, and its pull requests and issues show here.</p>
      ) : (
        <>
          <ul aria-label="Repositories" className="mt-3 divide-y divide-border border-y border-border">
            {repos.map((r) => {
              const { data, error } = reads[r.repo] ?? {}, main = mainWords(data?.main, now)
              return (
                <li key={r.repo} data-repo={r.repo}>
                  <Button type="button" variant="ghost" aria-pressed={only === r.repo} disabled={repos.length < 2} onClick={() => setOnly(only === r.repo ? "" : r.repo)}
                    title={repos.length < 2 ? undefined : only === r.repo ? "Show every repository" : "Show only this repository"}
                    className="h-auto w-full flex-wrap justify-start gap-x-4 gap-y-0.5 rounded-none px-2 py-2 text-left text-xs font-normal whitespace-normal text-muted-foreground disabled:opacity-100 aria-pressed:bg-muted">
                    <span className="min-w-0 text-sm break-all text-foreground md:w-64">{r.repo}</span>
                    {data && <span className="tabular-nums md:w-36">{count(data.totals.pulls, "PR")}, {count(data.totals.issues, "issue")}</span>}
                    {main.text && <span className={cn("inline-flex min-w-0 items-center gap-1.5", main.tone === "red" && "text-foreground")}>
                      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", TONE[main.tone] ?? "bg-muted-foreground")} /><span className="break-words">{main.text}</span>
                    </span>}
                    {error && <span className="text-destructive">{data ? "Not read again. " : ""}{messages[error] ?? "GitHub did not answer."}</span>}
                  </Button>
                </li>
              )
            })}
          </ul>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup aria-label="List" size="sm" variant="outline" value={[kind]} onValueChange={(v: string[]) => v[0] && change({ kind: v[0] as Kind })}>
              <ToggleGroupItem value="pulls">Pull requests <span className="text-muted-foreground tabular-nums">{total("pulls")}</span></ToggleGroupItem>
              <ToggleGroupItem value="issues">Issues <span className="text-muted-foreground tabular-nums">{total("issues")}</span></ToggleGroupItem>
            </ToggleGroup>
            {!pulls && <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-9" onClick={() => setMaking(true)}>New issue</Button>}
            {pulls && (
              <ToggleGroup aria-label="Show" size="sm" variant="outline" value={[view.show]} onValueChange={(v: string[]) => v[0] && change({ show: v[0] as Show })}>
                <ToggleGroupItem value="needs">Needs me <span className="text-muted-foreground tabular-nums">{inRepo.filter((x) => x.needs).length}</span></ToggleGroupItem>
                <ToggleGroupItem value="stalled" title="Nobody is on it: quiet, no check running, and its chat at rest or not found">Stalled <span className="text-muted-foreground tabular-nums">{inRepo.filter((x) => x.stalled).length}</span></ToggleGroupItem>
                <ToggleGroupItem value="all">All</ToggleGroupItem>
              </ToggleGroup>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Input type="search" aria-label="Search" placeholder={pulls ? "Search pull requests" : "Search issues"} value={q} onChange={(e) => setQ(e.target.value)} className="h-7 w-auto min-w-0 grow basis-full sm:basis-0 pointer-coarse:h-9" />
            <Popover>
              <PopoverTrigger render={<Button type="button" variant="outline" size="sm" />}><ListFilter aria-hidden="true" />Filter{on ? ` (${on})` : ""}</PopoverTrigger>
              <PopoverContent align="end" aria-label="Filters">
                <Pick label="Author" value={author} onChange={set("author")} options={listed((x) => [x.author], author)} />
                <Pick label="Label" value={label} onChange={set("label")} options={listed((x) => x.labels.map((l) => l.name), label)} />
                <Pick label="Assigned to" value={assignee} onChange={set("assignee")} options={[[NOBODY, "Nobody"], ...listed((x) => x.assignees, assignee)]} />
                {pulls && <Pick label="Checks" value={checks} onChange={set("checks")} options={[["passed", "Passed"], ["failing", "Failing"], ["running", "Running"], ["waiting", "Waiting"], ["none", "None"]]} />}
                {pulls && <Pick label="Draft" value={draft} onChange={set("draft")} options={[["draft", "Drafts"], ["open", "Not drafts"]]} />}
                <Button type="button" variant="ghost" size="xs" disabled={!on} className="self-end" onClick={() => setFilters(NONE)}>Clear</Button>
              </PopoverContent>
            </Popover>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" />}><span className="sr-only">Sort: </span>{SORTS.find(([id]) => id === sort)?.[1]}<ChevronDown aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-40">
                <DropdownMenuRadioGroup value={sort} onValueChange={(v) => change({ sort: v as string })}>
                  {SORTS.filter(([id]) => pulls || id !== "ready").map(([id, words]) => <DropdownMenuRadioItem key={id} value={id} closeOnClick>{words}</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {rows.length ? (
            <ul aria-label={pulls ? "Pull requests" : "Issues"} className="mt-2 divide-y divide-border">
              {drawn}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-2 px-2 py-6 text-sm text-muted-foreground">
              {q || on ? <><p>Nothing matches.</p><Button type="button" variant="outline" size="sm" onClick={() => { setQ(""); setFilters(NONE) }}>Clear search and filters</Button></>
                : waiting ? <p>Reading GitHub…</p>
                : inRepo.length ? <><p>{view.show === "stalled" ? "Nothing is stalled." : "Nothing needs you."} {inRepo.length === 1 ? "1 pull request is" : `${inRepo.length} pull requests are`} open.</p><Button type="button" variant="outline" size="sm" onClick={() => change({ show: "all" })}>Show all</Button></>
                : repos.some((r) => (!only || r.repo === only) && !reads[r.repo]?.data) ? <p>GitHub was not read. The repository’s line above says why.</p>
                : <p>{pulls ? "No open pull requests." : "No open issues."}</p>}
            </div>
          )}
          {repos.map((r) => {
            const d = reads[r.repo]?.data
            return d && d.totals[kind] > d[kind].length && (!only || only === r.repo) ? <p key={r.repo} className="mt-2 px-2 text-xs text-muted-foreground">Only the {d[kind].length} last changed of {d.totals[kind]} in {r.repo} are listed.</p> : null
          })}
        </>
      )}
      {open && <GithubReferences key={open.at} first={open.n} carryOn={open.carryOn} chat={open.chat} project={open.project} store={viewStore} openLink={openLink} Markdown={Markdown} onChat={onChat} onIssue={onIssue} pane="page" />}
      {making && <NewIssue repos={repos.map((r) => r.repo)} first={only || repos[0]?.repo || ""} openLink={openLink} close={() => setMaking(false)}
        call={(repo, act) => { const r = repos.find((y) => y.repo === repo); return call("githubIssue", { id: reads[repo]?.id ?? r?.id ?? "", ...(act && { act }) }) as Promise<IssueAnswer> }}
        made={(repo, number, showing) => { void read(); if (showing) { setMaking(false); open1.current({ repo, number }) } }} />}
    </div>
  )
}
