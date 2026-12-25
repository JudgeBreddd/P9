// What GitHub keeps about a pull request's files (pr-files.mjs): the Diff tab's Viewed boxes, GitHub's own, so they match
// the website, and the Checks tab's open CodeQL notes. A failed read of either leaves the rest of the view as it is.
import * as React from "react"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { TAP } from "./github-review"

type State = "VIEWED" | "UNVIEWED" | "DISMISSED"
type Note = { number: number; level: string; title: string; text: string; path: string; line: number | null; url: string | null }
export type FilesAnswer = { status?: number; body?: { repo?: string; head?: string; total?: number; files?: { path: string; state: State }[]; checked?: "now" | "older" | "never"; notes?: Note[]; more?: boolean; error?: string; output?: string; left?: boolean } }
export type ViewedBox = { on: boolean; changed: boolean; busy: boolean; set: (on: boolean) => void }

const WHY: Record<string, string> = {
  "no-code-scanning": "CodeQL is not set up for this repository, or the current login cannot read its notes.",
  "github-link-changed": "The project’s GitHub link changed. Close this and open it again.",
  "gh-missing": "The GitHub CLI (gh) is not installed on the machine running P9.",
  "gh-signed-out": "GitHub is signed out on the machine running P9: run gh auth login there.",
  "viewed-unknown": "GitHub did not say whether it took the tick.",
}
const reason = (r: FilesAnswer) => { const e = r.body?.error ?? ""; return e === "github-refused" ? `GitHub refused it: ${(r.body?.output ?? "").trim().slice(0, 300) || "no reason given"}` : WHY[e] ?? "GitHub did not answer." }
// A P9 too old for this has no such route: nothing of it shows, as before.
const tooOld = (r: FilesAnswer | null) => r?.body?.error === "daemon-outdated" || (r?.status === 404 && !r.body?.error)
type Call = (ask?: { notes?: true; act?: object }) => Promise<FilesAnswer>

/** One read each time its tab shows or the view's commit changes, without one too (GitHub did not give it: the daemon
 * asks for itself); again: reads it now. While held (a tick is on its way) a read waits, as it could bring back the state before the tick. */
function useRead(ask: () => Promise<FilesAnswer>, head: string, showing: boolean, stamp: number) {
  const [answer, setAnswer] = React.useState<FilesAnswer | null>(null)
  const askRef = React.useRef(ask), reads = React.useRef(0), out = React.useRef(false), held = React.useRef(0), due = React.useRef(false)
  askRef.current = ask
  React.useEffect(() => () => { reads.current = -1 }, [])
  const again = async () => {
    if (held.current) { due.current = true; return }
    out.current = true
    const mine = ++reads.current, r = await askRef.current().catch(() => ({}) as FilesAnswer)
    if (mine === reads.current) { out.current = false; setAnswer(r) }
  }
  React.useEffect(() => { if (showing) void again() }, [showing, head, stamp]) // eslint-disable-line react-hooks/exhaustive-deps
  const hold = () => { held.current++; if (out.current) { reads.current++; out.current = false; due.current = true } } // a read still on its way is asked again after
  const release = (reread: boolean) => {
    if (reread) due.current = true
    if (--held.current || !due.current || reads.current < 0) return
    due.current = false; void again()
  }
  return { answer, setAnswer, again, hold, release }
}

export function useViewed({ call, repo, head, showing, stamp }: { call: Call; repo: string; head: string; showing: boolean; stamp: number }) {
  const { answer, setAnswer, again, hold, release } = useRead(() => call(), head, showing, stamp)
  const [busy, setBusy] = React.useState<string[]>([])
  const [error, setError] = React.useState<{ path: string; on: boolean; text: string } | null>(null)
  React.useEffect(() => setError(null), [stamp, head])
  const [pushed, setPushed] = React.useState("") // the shown commit, once GitHub has a newer one
  const v = answer?.status === 200 ? answer.body! : null
  const moved = !!v && !!head && (v.head !== head || pushed === head)
  const mark = (path: string, state: State) => setAnswer((a) => a?.body?.files ? { ...a, body: { ...a.body, files: a.body.files.map((f) => f.path === path ? { ...f, state } : f) } } : a)
  const set = async (path: string, was: State, on: boolean) => {
    hold(); setError(null); setBusy((b) => [...b, path]); mark(path, on ? "VIEWED" : "UNVIEWED")
    const r = await call({ act: { act: "viewed", path, on, repo, head } }).catch(() => ({}) as FilesAnswer)
    setBusy((b) => b.filter((p) => p !== path))
    if (r.status !== 200) {
      mark(path, was)
      if (r.body?.error !== "pr-moved") setError({ path, on, text: `${path}: ${reason(r)}` })
      else { setPushed(head); if (r.body.left) setError({ path, on, text: `${path} is now ticked Viewed at the newer commit, which you have not seen, and P9 could not take that back. Refresh, then untick it.` }) }
    }
    release(r.status !== 200) // GitHub's own state, whatever became of the tick
  }
  const taken = !!error && !moved && !!v?.files?.some((f) => f.path === error.path && (f.state === "VIEWED") === error.on) // a read shows what was asked for
  const box = (path: string): ViewedBox | undefined => {
    const f = moved || !head ? undefined : v?.files?.find((x) => x.path === path)
    return f && { on: f.state === "VIEWED", changed: f.state === "DISMISSED", busy: busy.includes(path), set: (on) => void set(path, f.state, on) }
  }
  const line = (shown: string[], refresh: () => void) => {
    if (!answer || tooOld(answer)) return null
    const missing = (v?.total ?? 0) - (v?.files?.filter((f) => shown.includes(f.path)).length ?? 0)
    const button = (label: string, press: () => void) => <Button type="button" variant="outline" size="xs" className={TAP} onClick={press}>{label}</Button>
    return <div data-slot="pr-viewed" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {!head ? <><span role="alert">GitHub did not give this pull request’s newest commit, so there are no Viewed boxes here.</span>{button("Refresh", refresh)}</>
        : moved ? <><span role="alert" className="text-destructive">New commits were pushed, so this diff is an older one.</span>{button("Refresh", refresh)}</>
        : !v ? <><span role="alert">The Viewed boxes could not be read. {reason(answer)}</span>{button("Retry", () => void again())}</>
        : <><span role="status"><b className="font-medium text-foreground tabular-nums">{v.files!.filter((f) => f.state === "VIEWED").length} / {v.total} viewed</b></span>
          {missing > 0 && <span>{missing === 1 ? "1 file is" : `${missing} files are`} not in the diff shown here. Open on GitHub shows {missing === 1 ? "it" : "them"}.</span>}</>}
      {error && !taken && <span role="alert" className="text-destructive wrap-anywhere">{error.text}</span>}
    </div>
  }
  return { box, line }
}

const TONE: Record<string, string> = { critical: "text-destructive", high: "text-destructive", error: "text-destructive", medium: "text-(--status-amber)", warning: "text-(--status-amber)" }

export function CodeqlNotes({ call, head, stamp, showing, jump, openLink }: { call: Call; head: string; stamp: number; showing: boolean; jump: (at: string) => void; openLink: (url: string) => void }) {
  const { answer, again } = useRead(() => call({ notes: true }), head, showing, stamp)
  if (tooOld(answer)) return null
  const v = answer?.status === 200 ? answer.body! : null, notes = v?.notes ?? []
  const late = v && (v.checked === "never" ? "CodeQL has not read this pull request, so there may be notes later."
    : v.checked === "older" || (head && v.head !== head) ? `CodeQL has not read the newest commit in every language.${notes.length ? " These are from an earlier one, so a line may have moved." : ""}` : "")
  return <section aria-label="CodeQL notes" data-slot="codeql" className="mb-3 flex flex-col gap-1 group-has-data-[slot=github-check]/checks:hidden">
    <h3 className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><b className="font-medium text-foreground">CodeQL notes</b>{notes.length > 0 && <span className="tabular-nums">{notes.length}{v?.more && "+"}</span>}</h3>
    {!answer ? <p role="status" className="text-muted-foreground">Reading CodeQL’s notes…</p>
      : !v ? <p role="status">{reason(answer)}</p> : late ? <p role="status">{late}</p> : !notes.length && <p className="text-muted-foreground">No CodeQL notes.</p>}
    {answer && (!v || late) && <Button type="button" variant="outline" size="xs" className={cn("self-start", TAP)} onClick={() => void again()}>Read again</Button>}
    {notes.length > 0 && <ul className="flex flex-col">{notes.map((n) => <li key={n.number} data-note={n.number} className="flex flex-col gap-0.5 border-b border-border/60 py-1.5 pointer-coarse:gap-2">
      <span className="flex items-baseline gap-2"><span className={cn("shrink-0 font-mono text-xs", TONE[n.level] ?? "text-muted-foreground")}>{n.level}</span><span className="min-w-0 flex-1 font-medium wrap-anywhere">{n.title}</span>
        {n.url && <Button type="button" variant="ghost" size="xs" className={TAP} onClick={() => openLink(n.url!)}>Open<ExternalLink /></Button>}</span>
      {n.text && n.text !== n.title && <span className="whitespace-pre-wrap text-muted-foreground wrap-anywhere">{n.text}</span>}
      {n.path && <Button type="button" variant="ghost" size="xs" className={cn("h-auto min-w-0 self-start p-0 font-mono whitespace-normal text-link wrap-anywhere", TAP)} onClick={() => jump(n.path + (n.line ? `:${n.line}` : ""))}>{n.path}{n.line && `:${n.line}`}</Button>}
    </li>)}</ul>}
    {v?.more && <p className="text-xs text-muted-foreground">There may be more. Open on GitHub shows them.</p>}
  </section>
}
