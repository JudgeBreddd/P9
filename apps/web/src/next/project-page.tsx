import * as React from "react"
import { AlertTriangleIcon, FolderIcon, PlusIcon } from "lucide-react"

import { Button } from "@/components/ui/button"

// A project's page on /next, read only: its name and line, where its chats start, its instructions and its chats. The
// daemon's record (GET /projects/:id) as the old page reads it (projects-view.mjs openProject); the chats are the
// store's own rows, so a chat starting or ending shows without reading the project again.
type Project = {
  id: string
  name: string
  about?: string
  work: { kind: string; folder: string | null }
  found: boolean
  instructions?: string
}
type Row = { id: string; title: string; updated: string; state: string; archived: boolean; projectId: string | null }
type Read = { status?: number; body?: { project?: Project } }

const STATE: Record<string, string> = { running: "Working", "needs-review": "Needs you" }

export function ProjectPage({ id, read, chats, onOpenChat, onNewChat, onClose }: {
  id: string
  read: (id: string) => Promise<Read>
  chats: Row[]
  onOpenChat: (id: string) => void
  onNewChat: () => void
  onClose: () => void
}) {
  const [got, setGot] = React.useState<{ id: string; project?: Project; gone?: boolean; failed?: boolean } | null>(null)
  const [all, setAll] = React.useState(false)
  const [tries, setTries] = React.useState(0)
  React.useEffect(() => {
    let live = true
    setAll(false)
    read(id).then((r) => {
      if (!live) return
      if (r?.status === 200 && r.body?.project) setGot({ id, project: r.body.project })
      else setGot({ id, gone: r?.status === 404, failed: r?.status !== 404 })
    })
    return () => { live = false }
  }, [id, read, tries])
  const p = got?.id === id ? got.project : undefined
  const kids = chats.filter((c) => c.projectId === id && !c.archived)
  const lines = (p?.instructions ?? "").split("\n")
  const rest = lines.length - 3

  return (
    <div data-slot="project-page" className="mt-6 flex flex-col gap-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-medium text-foreground">{p?.name ?? (got?.id === id && got.gone ? "Project not found" : "Project")}</h1>
          {p?.about && <p className="mt-1 text-sm text-muted-foreground">{p.about}</p>}
        </div>
        {p && (
          <Button type="button" size="sm" title="Starts in the work folder, with the instructions" onClick={onNewChat}>
            <PlusIcon /> New chat
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Done</Button>
      </div>

      {got?.id !== id ? (
        <p role="status" className="text-sm text-muted-foreground">Reading the project…</p>
      ) : got.gone ? (
        <p role="status" className="text-sm text-muted-foreground">This project was deleted or archived.</p>
      ) : got.failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          Could not read this project.{" "}
          <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setTries((n) => n + 1)}>Try again</Button>
        </p>
      ) : p && (
        <>
          {p.found ? (
            <div data-slot="project-folder" className="flex items-center gap-2 text-sm text-muted-foreground">
              <FolderIcon className="size-4 shrink-0" />
              <span>Work folder</span>
              {p.work.kind === "p9"
                ? <span className="text-foreground">P9's folder for this project</span>
                : <span className="min-w-0 truncate font-mono text-xs text-foreground" title="Chats in this project start here">{p.work.folder}</span>}
            </div>
          ) : (
            <div data-slot="project-folder" role="status" className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <div>
                <div className="font-medium text-foreground">Folder not found</div>
                <div className="text-muted-foreground">{p.work.folder ?? "Its folder"} was moved or deleted. New chats in this project can't start until P9 knows where it is.</div>
              </div>
            </div>
          )}

          <section aria-labelledby="pj-instr" className="flex flex-col gap-1.5">
            <h2 id="pj-instr" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Instructions</h2>
            {p.instructions ? (
              <>
                <p className="text-sm whitespace-pre-wrap text-foreground">{(all ? lines : lines.slice(0, 3)).join("\n")}</p>
                {rest > 0 && (
                  <Button type="button" variant="ghost" size="xs" className="self-start px-0 text-muted-foreground" aria-expanded={all} onClick={() => setAll((a) => !a)}>
                    {all ? "Show fewer lines" : `Show ${rest} more line${rest > 1 ? "s" : ""}`}
                  </Button>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">None yet.</p>
            )}
          </section>

          <section aria-labelledby="pj-chats" className="flex flex-col gap-1">
            <h2 id="pj-chats" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Chats {kids.length > 0 && <span className="ml-1 font-normal">{kids.length}</span>}
            </h2>
            {kids.length ? kids.map((c) => (
              <Button key={c.id} type="button" variant="ghost" data-slot="project-chat" className="h-auto justify-start gap-3 px-2 py-1.5 text-left font-normal" onClick={() => onOpenChat(c.id)}>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{c.title}</span>
                {STATE[c.state] && <span className="shrink-0 text-xs text-muted-foreground">{STATE[c.state]}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{c.updated}</span>
              </Button>
            )) : (
              <p className="text-sm text-muted-foreground">No chats yet. Start one with New chat.</p>
            )}
          </section>
        </>
      )}
    </div>
  )
}
