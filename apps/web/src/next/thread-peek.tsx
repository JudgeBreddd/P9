// A sidebar row's hover card (sidebar-nav's peek): what the row cuts short or leaves out, read from the chat's own row.
type Peek = {
  title: string
  agent: string
  model?: string
  projectName: string
  branch?: string
  updated?: string
  state: "running" | "idle" | "stopped" | "needs-review"
  asks?: number
  pr?: { number: number; draft: boolean; title: string } | null
  goal?: { title: string; steps: { done: boolean }[] } | null
}

const STATE = { running: "Working", "needs-review": "Needs you", stopped: "Stopped", idle: "Idle" } as const

export function ThreadPeek({ c }: { c: Peek }) {
  const done = c.goal?.steps.filter((s) => s.done).length ?? 0
  const rows: [string, string][] = [
    ...(c.projectName ? [["Project", c.projectName] as [string, string]] : []),
    ...(c.branch ? [["Branch", c.branch] as [string, string]] : []),
    ["Agent", c.model ? `${c.agent} · ${c.model}` : c.agent],
    ["Status", `${STATE[c.state]}${c.asks ? ` · ${c.asks === 1 ? "1 Ask" : `${c.asks} Asks`} open` : ""}${c.updated ? ` · ${c.updated === "now" ? "active now" : /^\d+[mhd]$/.test(c.updated) ? `last active ${c.updated} ago` : `last active ${c.updated}`}` : ""}`],
    ...(c.goal ? [["Goal", `${c.goal.title} (${done} of ${c.goal.steps.length} done)`] as [string, string]] : []),
    ...(c.pr ? [["PR", `#${c.pr.number}${c.pr.draft ? " (draft)" : ""} ${c.pr.title}`] as [string, string]] : []),
  ]
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium leading-snug break-words text-foreground">{c.title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
