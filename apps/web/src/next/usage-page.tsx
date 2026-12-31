// The Usage page on /next: the desktop footer's Usage and the phone's, one page. Limits are
// each agent's plan windows with the pace mark (helpers-later.mjs planWindows, the old screens' rows); Tokens and Cost are the old
// Usage window's history (usage-history.mjs, loaded the first time one opens). Each agent's sign-in (agent-sign-in.tsx,
// the wizard's own) sits in one group at the bottom, below every limit, total and tab, so a button never splits the numbers. Reads: the desktop's bridge (p9.usage,
// p9.usageTurns), else on a phone this origin's /usage routes, which the daemon serves the phone page.
import * as React from "react"

import { lazy } from "./lazy"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { esc } from "../helpers.mjs"
import { limitLines, paceRow, planWindows, profileLines } from "../helpers-later.mjs"
import { WIZ_ERR, TOO_OLD, TOO_OLD_FIX } from "../wiz-err.mjs"
import { phoneRequest, toLogin } from "./phone-chat.mjs"
import { loadSetup, setupStore } from "./setup-open"
import { AgentSignIn, type Login, type SignAct, type SignInAgent } from "./agent-sign-in"

const TooOld = lazy(() => import("./updates-popover"), "TooOld")

type Answer = { status: number; body: any }
type Api = { usage: () => Promise<Answer>; turns: ((days: number) => Promise<Answer>) | null }
const TABS = [["limits", "Limits"], ["tokens", "Tokens"], ["cost", "Cost"]] as const
type Tab = (typeof TABS)[number][0]

function usageApi(): Api | null {
  const p9 = (window as { p9?: { usage?: () => Promise<Answer>; usageTurns?: (days: number) => Promise<Answer> } }).p9
  if (p9?.usage) return { usage: p9.usage, turns: p9.usageTurns ?? null }
  if (!document.querySelector('meta[name="p9-remote"]')) return null
  // A body that is not JSON (cut short) reads as {}, which the page treats as a failed read.
  const get = (path: string) => fetch(path, { cache: "no-store" })
    .then(async (r) => {
      if (r.status === 401) toLogin() // keeps unsaved drafts first
      return { status: r.status, body: await r.json().catch(() => ({})) }
    }, () => ({ status: 503, body: {} }))
  return { usage: () => get("/usage"), turns: (days) => get("/usage/turns?days=" + days) }
}

// Each agent's sign-in, read with the limits it affects. The desktop asks main (p9.agentLogin, which holds the vendor's
// page) and /setup for who is signed in, as the setup wizard does; a phone asks the daemon's /phone/sign-in routes, which
// hand over only a checked vendor address and code.
type Entry = SignInAgent & { signedIn: boolean; login: Login }
type SignApi = { read: () => Promise<Entry[] | null>; act: (what: SignAct, agent: string, code: string) => Promise<Answer> }
const named = (agents: any[]) => agents.map((a) => ({ short: a.name, ...a })) as SignInAgent[] // an older daemon's has no short
function signInApi(): SignApi | null {
  const p9 = (window as { p9?: any }).p9
  if (p9?.agentLogin && p9.chat) return {
    read: async () => {
      const [agents, setup, state] = await Promise.all([p9.chat("agents", {}).catch(() => null), loadSetup(), p9.agentLogin("state").catch(() => null)])
      if (agents?.status !== 200 || !setup) return null
      setupStore.set(setup) // the bell's Set up row follows a sign-in made here
      return named(agents.body.agents).map((a) => ({ ...a, signedIn: !!setup[a.id], login: state?.status === 200 ? state.body[a.id] ?? {} : {} }))
    },
    act: (what, agent, code) => what === "code" ? p9.agentLogin("code", agent, code) : p9.agentLogin(what, agent),
  }
  if (!document.querySelector('meta[name="p9-remote"]')) return null
  return {
    read: async () => {
      const [agents, state] = await Promise.all([phoneRequest("GET", "/agents"), phoneRequest("GET", "/phone/sign-in")])
      if (agents.status !== 200 || state.status !== 200) return null
      return named(agents.body.agents).filter((a) => state.body[a.id]).map((a) => {
        const { signedIn, external, name, how, ...login } = state.body[a.id]
        return { ...a, signedIn: !!signedIn, login }
      })
    },
    act: (what, agent, code) => phoneRequest("POST", "/phone/sign-in" + (what === "start" ? "" : "/" + what), what === "code" ? { agent, code } : { agent }),
  }
}

function useSignIns() {
  const api = React.useMemo(signInApi, [])
  const [entries, setEntries] = React.useState<Entry[] | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [code, setCode] = React.useState("")
  const [notes, setNotes] = React.useState<Record<string, { error?: string; detail?: string; info?: string } | null>>({})
  const seq = React.useRef(0)
  // The newest read wins; a failed one keeps the cards as last read.
  const read = React.useCallback(async () => {
    if (!api) return
    const at = ++seq.current, got = await api.read().catch(() => null)
    if (at === seq.current && got) setEntries(got)
  }, [api])
  // Every 20 s as the limits are, and every 2 s while a sign-in runs (its page and code arrive a moment after Sign in).
  const running = !!entries?.some((e) => e.login.running)
  React.useEffect(() => {
    void read()
    const t = setInterval(() => { if (!document.hidden) void read() }, running ? 2000 : 20000)
    return () => clearInterval(t)
  }, [read, running])
  const act = async (what: SignAct, agent: string) => {
    if (!api) return
    setBusy(true)
    const r = await api.act(what, agent, code.trim()).catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }))
    setBusy(false)
    setNotes((n) => ({ ...n, [agent]: r.status >= 400 ? { error: r.body?.error || String(r.status), detail: r.body?.detail }
      : what === "open" && r.body?.opened ? { info: "Opened the sign-in page in your browser. Sign in there, then enter the code." } : null }))
    if (what === "code" && r.status < 400) setCode("")
    void read()
  }
  const card = (e: Entry) => {
    const error = notes[e.id]?.error, detail = notes[e.id]?.detail ?? "", old = TOO_OLD.test(detail), [cause, fix] = error ? (WIZ_ERR as Record<string, string[]>)[error] || ["That did not work (" + error + ").", "Try again."] : []
    return (
      <AgentSignIn key={e.id} slot="usage-sign-in" agent={e} signedIn={e.signedIn} login={e.login} busy={busy} code={code} setCode={setCode}
        onSignIn={(what) => void act(what, e.id)} info={notes[e.id]?.info}>
        {error && <p role="alert" className="text-xs text-status-interrupted">{cause} {detail && <span className="font-mono">{detail} </span>}{old ? TOO_OLD_FIX(detail) + "sign in again." : fix}</p>}
        {old && <React.Suspense fallback={null}><TooOld text={detail} /></React.Suspense>}
      </AgentSignIn>
    )
  }
  return { entries, card, read }
}

function Limits({ data, names }: { data: any; names: Record<string, string> }) {
  const now = Date.now()
  const lines = data.limits ? limitLines(data.limits, names, now) : []
  return (
    <div className="flex flex-col gap-3">
      {lines.map((l: any) => {
        // As the phone's plan cards: a tool signed out or not reporting shows its line; else when it was
        // last read and the shared plan beside the name (the server sends null for a tool never signed in), then helpers.paceRow's rows (escaped HTML).
        const off = !data.limits[l.id] || data.limits[l.id].notReported || data.limits.signedOut?.includes(l.id), note = (off ? l.text
          : "Last read " + l.text.split(" · ").at(-1).replace(/ old$/, " ago") + (l.shared ? " · shared plan with " + l.shared : "")) + l.spent
        const rows = off ? "" : planWindows(data.limits[l.id]).map(([label, w, mins]: [string, any, number]) => paceRow(label, w, mins, now)).join("")
        return (
          <article key={l.id} data-agent={l.id} data-stale={l.stale ? "" : undefined} className={cn("flex flex-col gap-2.5 rounded-xl border border-border p-3", l.stale && "opacity-70")}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h3 className="text-sm font-medium">{l.name} plan</h3>
              <span className="text-xs text-muted-foreground">{note}</span>
            </div>
            {rows && <div dangerouslySetInnerHTML={{ __html: rows }} />}
          </article>
        )
      })}
      {data.state === "unavailable" ? (
        <p className="text-xs text-muted-foreground">No chat token records yet. Token counts arrive when a P9 chat turn ends.</p>
      ) : (
        <>
          {data.state === "stale" && <p className="text-xs text-status-interrupted">The latest usage record is more than 15 minutes old.</p>}
          <p data-slot="usage-totals" className="text-xs text-muted-foreground tabular-nums">
            <b className="text-foreground">{data.totals.inputTokens.toLocaleString()}</b> in · <b className="text-foreground">{data.totals.outputTokens.toLocaleString()}</b> out
            · <b className="text-foreground">{data.totals.costUsd > 0 && data.totals.costUsd < 0.005 ? "< $0.01" : "$" + data.totals.costUsd.toFixed(2)}</b> at API prices
          </p>
          {data.tokens && <p data-tokens className="text-xs text-muted-foreground">Tokens counted: {data.tokens}</p>}
        </>
      )}
      {/* Each provider profile's spend on its own line, outside the Claude totals and whatever their state (helpers-later.mjs). */}
      {data.profiles?.length > 0 && <div className="text-xs text-muted-foreground" dangerouslySetInnerHTML={{ __html: profileLines(data, "") }} />}
    </div>
  )
}

// The Tokens and Cost range and grouping the user last picked: kept while the window lives, so a reopened page keeps them
// (the old usage window's rule). ponytail: this window's memory only; a reload starts at 7 days by model.
const kept = { days: 7, by: "model" }

export function UsagePage({ names, onClose }: { names: Record<string, string>; onClose: () => void }) {
  const api = React.useMemo(usageApi, [])
  const signIns = useSignIns()
  const [data, setData] = React.useState<any>(null)
  const [failed, setFailed] = React.useState(false)
  const [tab, setTab] = React.useState<Tab>("limits")
  const [hist, setHist] = React.useState<{ days: number; by: string; page: any }>({ ...kept, page: null })
  const [draw, setDraw] = React.useState<{ html?: (u: unknown, e: typeof esc, n: Record<string, string>) => string; failed?: boolean }>({})
  const usageSeq = React.useRef(0), turnsSeq = React.useRef(0)

  // The newest read wins; a failed one says so and keeps nothing of the last (the plan limits carry their own age).
  const readUsage = React.useCallback(async () => {
    if (!api) return
    const seq = ++usageSeq.current, r = await api.usage().catch(() => null)
    if (seq !== usageSeq.current) return
    const ok = r?.status === 200 && r.body && Object.keys(r.body).length && r.body.totals
    setData(ok ? r.body : null); setFailed(!ok)
  }, [api])
  // Limits move with every turn anywhere: read again each 20 s while the page is shown and the window is.
  React.useEffect(() => {
    void readUsage()
    const t = setInterval(() => { if (!document.hidden) void readUsage() }, 20000)
    return () => clearInterval(t)
  }, [readUsage])

  const readTurns = React.useCallback(async (days: number) => {
    if (!api?.turns) return
    const seq = ++turnsSeq.current, r = await api.turns(days).catch(() => null)
    if (seq !== turnsSeq.current) return
    // 404: a daemon older than the route keeps no history.
    const page = r?.status === 200 && typeof r.body?.state === "string" ? { ...r.body, days } : { state: r?.status === 404 ? "unsupported" : "unavailable", days }
    setHist((h) => ({ ...h, page }))
  }, [api])
  // Tokens and Cost: read when opened and when the range changes, each minute while open. Every 5 s while it says
  // "rebuilding", and six times after "unavailable" (P9 may only just have started), then each minute again. It counts its
  // own ticks, not answers, so a P9 that never answers is not asked fast for ever.
  const tabsShown = !!api?.turns && data?.telemetryTab !== false
  const onHistory = tab !== "limits" && tabsShown
  const wait = ["rebuilding", "unavailable"].find((s) => s === hist.page?.state)
  React.useEffect(() => {
    if (!onHistory) return
    if (!draw.html && !draw.failed) import("../usage-history.mjs").then((m) => setDraw({ html: m.historyHtml }), () => setDraw({ failed: true }))
    void readTurns(hist.days)
    let n = 0
    const t = setInterval(() => {
      if (document.hidden || wait === "unavailable" && ++n > 6 && n % 12) return
      void readTurns(hist.days)
    }, wait ? 5000 : 60000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onHistory, hist.days, wait, readTurns])

  const pick = (to: Tab) => { setTab(to); requestAnimationFrame(() => document.getElementById("utab-" + to)?.focus()) }
  const onTabKey = (e: React.KeyboardEvent) => {
    const at = TABS.findIndex(([id]) => id === tab)
    const to = ({ ArrowRight: at + 1, ArrowLeft: at + TABS.length - 1, Home: 0, End: TABS.length - 1 } as Record<string, number>)[e.key]
    if (to === undefined) return
    e.preventDefault(); pick(TABS[to % TABS.length][0])
  }
  // The history's own buttons (range, breakdown) are in its HTML: one click handler reads their data attributes.
  const onHistoryClick = (e: React.MouseEvent) => {
    const d = (e.target as HTMLElement).closest<HTMLElement>("[data-uh-days],[data-uh-by]")?.dataset
    if (d?.uhDays) setHist((h) => ({ ...h, days: (kept.days = +d.uhDays!) }))
    if (d?.uhBy) setHist((h) => ({ ...h, by: (kept.by = d.uhBy!) }))
  }

  return (
    <div data-slot="footer-page" data-page="usage" className="mt-6 rounded-2xl border border-border bg-panel p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium text-foreground">Usage</div>
        <div className="flex items-center gap-1">
          {api && <Button type="button" variant="ghost" size="xs" onClick={() => { void readUsage(); void signIns.read(); if (onHistory) void readTurns(hist.days) }}>Refresh</Button>}
          <Button type="button" variant="ghost" size="xs" onClick={onClose}>Done</Button>
        </div>
      </div>
      {!api ? (
        <p className="mt-2 text-xs text-muted-foreground">Usage is read from P9: open this page in the app or on a signed-in phone.</p>
      ) : (
        <>
          {tabsShown && (
            <div role="tablist" aria-label="Usage views" className="mt-3 flex gap-1" onKeyDown={onTabKey}>
              {TABS.map(([id, label]) => (
                <Button key={id} id={"utab-" + id} type="button" role="tab" size="xs" variant={tab === id ? "secondary" : "ghost"}
                  aria-selected={tab === id} aria-controls="upanel" tabIndex={tab === id ? 0 : -1} onClick={() => pick(id)}>{label}</Button>
              ))}
            </div>
          )}
          <div id="upanel" role={tabsShown ? "tabpanel" : undefined} aria-labelledby={tabsShown ? "utab-" + tab : undefined} className="mt-3">
            {tab === "limits" || !tabsShown ? (
              data ? <Limits data={data} names={names} />
                : <p className="text-xs text-muted-foreground">{failed ? "Usage unavailable: P9 did not answer. It is read again in 20 seconds." : "Loading…"}</p>
            ) : draw.html ? (
              <div className="next-usage" onClick={onHistoryClick} dangerouslySetInnerHTML={{ __html: draw.html({ ...hist, tab }, esc, names) }} />
            ) : draw.failed ? (
              <p className="text-xs text-muted-foreground">This view could not load. P9 may have been updated.{" "}
                <Button type="button" variant="link" size="xs" onClick={() => location.reload()}>Reload</Button></p>
            ) : <p className="text-xs text-muted-foreground">Loading…</p>}
          </div>
          {!!signIns.entries?.length && (
            <section data-slot="sign-in-cards" aria-label="Sign-ins" className="mt-3 flex flex-col divide-y divide-border rounded-xl border border-border px-3 py-1">
              {signIns.entries.map((e) => signIns.card(e))}
            </section>
          )}
        </>
      )}
    </div>
  )
}
