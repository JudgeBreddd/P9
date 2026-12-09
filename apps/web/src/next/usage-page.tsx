// The Usage page on /next (MIGRATION-PLAN.md row 293a): the desktop footer's Usage and the phone's, one page. Limits are
// each agent's plan windows with the pace mark (helpers.mjs planWindows, the old screens' rows); Tokens and Cost are the old
// Usage window's history (usage-history.mjs, loaded the first time one opens). Reads: the desktop's bridge (p9.usage,
// p9.usageTurns), else on a phone this origin's /usage routes, which the daemon serves the phone page.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { countdown, esc, limitLines, paceOf, planWindows, windowState, PACE } from "../helpers.mjs"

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
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }), () => ({ status: 503, body: {} }))
  return { usage: () => get("/usage"), turns: (days) => get("/usage/turns?days=" + days) }
}

// One window: label, % left, the pace word (with the daemon's forecast), the bar (fill = used, tick = even pace), the reset.
function PaceRow({ label, w, mins, now }: { label: string; w: any; mins: number; now: number }) {
  const st = windowState(w, now), used = st ? Math.round(st.used) : 0, pace = st?.fresh ? null : paceOf(w, mins, now)
  const word = !w ? "not recorded" : st?.fresh ? "new window" : pace ? PACE[pace.state as keyof typeof PACE][0] : ""
  const proj = pace && Number.isFinite(w.projected) ? w.projected : null
  return (
    <div data-slot="pace-row" data-pace={pace?.state} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <b className="font-medium tabular-nums">{w ? `${100 - used}% left` : "—"}</b>
        <span className={cn(pace?.state === "ahead" ? "text-status-interrupted" : "text-muted-foreground")}
          title={pace ? PACE[pace.state as keyof typeof PACE][1] : undefined}>
          {word}{proj !== null && ` · ${proj}% at reset`}
        </span>
        {w?.resetsAt && !st?.fresh && <span className="ml-auto text-muted-foreground">resets in {countdown(w.resetsAt - now)}</span>}
      </div>
      <div role="img" aria-label={`${label}: ${w ? used + "% used" : "not recorded"}`} className="relative h-1.5 w-full rounded-full bg-secondary">
        <div className={cn("h-full rounded-full", pace?.state === "ahead" ? "bg-status-interrupted" : "bg-success")} style={{ width: `${used}%` }} />
        {pace && <span aria-hidden="true" className="absolute -top-0.5 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-primary"
          style={{ left: `${Math.max(2, Math.min(98, Math.round(pace.elapsed * 100)))}%` }} />}
      </div>
    </div>
  )
}

function Limits({ data, names }: { data: any; names: Record<string, string> }) {
  const now = Date.now()
  const lines = data.limits ? limitLines(data.limits, names, now) : []
  return (
    <div className="flex flex-col gap-3">
      {lines.map((l: any) => {
        const rows = planWindows(data.limits[l.id])
        return (
          <article key={l.id} data-agent={l.id} className={cn("flex flex-col gap-2.5 rounded-xl border border-border p-3", l.stale && "opacity-70")}>
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-medium">{l.name} plan</h3>
              {l.spent && <span className="text-xs text-muted-foreground">{l.spent.replace(/^ · /, "")}</span>}
            </div>
            {rows.length ? rows.map(([label, w, mins]: [string, any, number]) => <PaceRow key={label} label={label} w={w} mins={mins} now={now} />)
              : <p className="text-xs text-muted-foreground">{l.text}</p>}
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
        </>
      )}
    </div>
  )
}

export function UsagePage({ names, onClose }: { names: Record<string, string>; onClose: () => void }) {
  const api = React.useMemo(usageApi, [])
  const [data, setData] = React.useState<any>(null)
  const [failed, setFailed] = React.useState(false)
  const [tab, setTab] = React.useState<Tab>("limits")
  const [hist, setHist] = React.useState<{ days: number; by: string; page: any }>({ days: 7, by: "model", page: null })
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
  // Tokens and Cost: read when opened and when the range changes, each minute while open, 5 s after a "rebuilding" answer.
  const onHistory = tab !== "limits"
  React.useEffect(() => {
    if (!onHistory) return
    if (!draw.html && !draw.failed) import("../usage-history.mjs").then((m) => setDraw({ html: m.historyHtml }), () => setDraw({ failed: true }))
    void readTurns(hist.days)
    const t = setInterval(() => { if (!document.hidden) void readTurns(hist.days) }, hist.page?.state === "rebuilding" ? 5000 : 60000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onHistory, hist.days, hist.page?.state === "rebuilding", readTurns])

  const tabsShown = !!api?.turns && data?.telemetryTab !== false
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
    if (d?.uhDays) setHist((h) => ({ ...h, days: +d.uhDays! }))
    if (d?.uhBy) setHist((h) => ({ ...h, by: d.uhBy! }))
  }

  return (
    <div data-slot="footer-page" data-page="usage" className="mt-6 rounded-2xl border border-border bg-panel p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium text-foreground">Usage</div>
        <div className="flex items-center gap-1">
          {api && <Button type="button" variant="ghost" size="xs" onClick={() => { void readUsage(); if (onHistory) void readTurns(hist.days) }}>Refresh</Button>}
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
        </>
      )}
    </div>
  )
}
