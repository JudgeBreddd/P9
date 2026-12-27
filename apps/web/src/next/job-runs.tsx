// A macro job's opened row in the Library (library-rows.tsx): its last runs with the end of what each printed, and, when its
// macro is not the one that was approved, what changed and the button to approve it. While the row is open they are read from GET /jobs/:id/runs.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { LIVE, changedLines, helpText, named, seen, tookFor, upper, waits, wentHow, when } from "../schedule-rules.mjs"
import { OutsideNote, type Job, type Run } from "./jobs"
import { ORDER } from "./macro-form"

type Answer = { status?: number; body?: any }
type Kept = { name: string; command: string; args?: unknown[] }
type Detail = { runs: Run[]; was: Kept; now: (Kept & { rev: string }) | null; ask?: string; words?: string }
const PRE = "max-h-72 overflow-auto font-mono whitespace-pre-wrap text-foreground wrap-anywhere"

export function JobRuns({ job, off, read, save, startChat }: { job: Job & { script: object }; off: boolean; read: () => Promise<Answer>; save: (body: object) => void; startChat: (text: string) => void }) {
  const [got, setGot] = React.useState<Detail | null>(null)
  const [bad, setBad] = React.useState(false)
  const ref = React.useRef(read); ref.current = read
  const live = !!got?.runs.some((r) => LIVE.includes(r.state)) || !!(job.last && LIVE.includes(job.last.state))
  const stamp = [job.last?.id, job.last?.state, job.paused, job.fail?.at, job.script.rev].join()
  React.useEffect(() => {
    let on = true
    const go = () => void ref.current().catch((): Answer => ({})).then((r) => { if (!on) return; setBad(r.status !== 200); if (r.status === 200) setGot(r.body) })
    go()
    const t = live ? setInterval(go, 3000) : undefined
    return () => { on = false; clearInterval(t) }
  }, [stamp, live])
  if (!got) return <span role="status" className="text-muted-foreground">{bad ? "Its runs could not be read." : "Reading its runs…"}</span>
  const { was, now, ask } = got, { project, macro, inputs, minutes } = job.script
  const lines = now && changedLines(was, now), changed = lines?.some(([k]: string[]) => k !== " ")
  const back = now?.rev === job.script.rev // changed, then changed back
  const okay = now && (ask === "macro-changed" || ask === "not-approved")
  const late = !job.everyMinutes && !job.clock && Date.parse(job.nextRun) <= Date.now() // a once job past its time runs as soon as it is approved
  const failed = got.runs.find((r) => !LIVE.includes(r.state) && r.state !== "skipped")
  return (<>
    {bad && <span role="status" className="text-muted-foreground">Its runs could not be read again. What was last read is shown.</span>}
    {okay ? (
      <div role="group" aria-label="What changed" data-slot="job-okay" className="flex flex-col gap-2 rounded-md border border-border p-2">
        <span className="text-foreground">{ask === "not-approved" ? "An agent set this up in Unrestricted mode, so you have not approved it yet." : back ? "Its macro was changed after you approved it. It is now the one you approved again." : "Its macro was changed after you approved it, so it does not run."}
          {changed ? " Lines with − were in the script before; lines with + are in it now." : ask === "macro-changed" && !back ? " The script is the same; its name or another setting changed." : ""}</span>
        {was.name !== now.name && <span className="text-muted-foreground wrap-anywhere">Named <span className={ORDER}>{seen(now.name)}</span>; before, <span className={ORDER}>{seen(was.name)}</span>.</span>}
        <pre tabIndex={0} aria-label="The script, with what changed" className={PRE}>{lines!.map(([k, l]: string[], i: number) => (
          <span key={i} data-line={k} className={"block " + ORDER + " " + (k === "-" ? "bg-destructive/15" : k === "+" ? "bg-ring/15" : "")}>{changed ? (k === "-" ? "− " : k + " ") : ""}{seen(l) || " "}</span>
        ))}</pre>
        <OutsideNote command={now.command} />
        <span data-slot="job-with" className="flex flex-col text-muted-foreground wrap-anywhere">
          {named(now.args, inputs).map((l: string, i: number) => <span key={i} className={ORDER}>{l}</span>)}
          <span>Stops after {minutes} min</span>
        </span>
        <Button type="button" size="sm" className="self-start max-sm:h-9" disabled={off}
          onClick={() => save({ id: job.id, paused: false, script: { project, macro, rev: now.rev, ...(inputs?.length && { inputs }), minutes } })}>{!job.paused ? "Approve this script" : late ? "Approve and run now" : "Approve and resume"}</Button>
      </div>
    ) : <pre tabIndex={0} aria-label="The script it runs" className={PRE + " " + ORDER}>{seen((now ?? was).command)}</pre>}
    {ask && !okay && !job.fail && <span className="text-destructive wrap-anywhere">{upper(got.words)}</span>}
    <span className="font-medium text-foreground">Runs</span>
    {!got.runs.length && <span className="text-muted-foreground">None yet.</span>}
    <ul aria-label="Runs" className="flex flex-col gap-1">
      {got.runs.map((r, i) => {
        const line = <><span className={r.state === "failed" || r.state === "lost" || r.why === "time" ? "text-destructive" : r.state === "exited" ? "text-foreground" : "text-muted-foreground"}>{wentHow(r)}</span><span className="text-muted-foreground"> · {when(new Date(r.started).toISOString())}{tookFor(r) && " · took " + tookFor(r)}{r.trigger === "now" ? " · Run now" : r.due && r.started - r.due > 300000 ? ` · missed at ${when(new Date(r.due).toISOString())}` : ""}</span></>
        return (
          <li key={r.id} data-slot="job-run" data-state={r.state}>
            {r.tail ? <details open={i === 0 || undefined}><summary className="cursor-pointer py-0.5 max-sm:py-2">{line}</summary><pre tabIndex={0} aria-label="The end of its output" className={"mt-1 rounded-md border border-border p-2 " + PRE}>{r.tail}</pre></details>
              : <span className="block py-0.5 pl-3.5">{line}</span>}
          </li>
        )
      })}
    </ul>
    {failed && (failed.state === "failed" || failed.why === "time") && !waits(job) && (
      <Button type="button" variant="outline" size="xs" className="self-start max-sm:h-9" disabled={off} onClick={() => startChat(helpText(job.text, failed, failed.command ?? was.command))}>Start a chat with the output</Button>
    )}
  </>)
}
