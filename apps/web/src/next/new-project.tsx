// New project on live /next: the old screen's dialog on the same daemon routes. NextApp
// loads it lazily, on the first Add project. The words and checks are project-rules.mjs's, the same as the old dialog's;
// the daemon checks again on create.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ERR, where as whereOf, slug, newProjectWork, startedLabel, sharedLine, leftLine } from "../project-rules.mjs"

type Answer = { status?: number; body?: any }
type Where = "p9" | "linked" | "new"
export type NewProjectStore = {
  createProject: (body: object) => Promise<Answer>
  startedIn: (folder: string) => Promise<Answer>
  pickDir: (title?: string, verb?: string, kind?: string) => Promise<string | null | undefined>
  chatAction: (id: string, what: "move", project: string) => Promise<string | null>
}

const PLACES: [Where, string, string][] = [
  ["p9", "In P9", "Chats start in P9's own folder for the project. Nothing else to pick."],
  ["linked", "In a folder I already have", "Chats start in your folder, for example a code project."],
  ["new", "In a new folder somewhere else", "P9 makes the folder where you choose."],
]
const QUIET = "P9 keeps its own notes for this project in its own folder. It adds nothing to yours."

// projects: the store's (with work, for the shared-folder line); chats: the rows the sidebar lists, for the started-here
// offer (only chats in no project, never ticked for you). made(id): the project's page opens.
export default function NewProject({ store, projects, chats, foldersOn, made, close }: {
  store: NewProjectStore
  projects: { id: string; name: string; work?: { kind: string; folder?: string | null } }[]
  chats: { id: string; archived?: boolean; projectId: string | null }[]
  // The linked machine the project is made on, by name (the open chat's): no picker here shows its folders.
  foldersOn?: string
  made: (id: string) => void
  close: () => void
}) {
  const [name, setName] = React.useState("")
  const [about, setAbout] = React.useState("")
  useCantKeep(name.trim() || about.trim() ? "the new project you are filling in" : null)
  // A linked machine's chat may be opened while this is up (Ctrl Tab): a folder picked here before is not for that machine.
  const [place, setW] = React.useState<Where>("p9"), w = foldersOn && place === "linked" ? "p9" : place
  const [linked, setLinked] = React.useState<string | undefined>(undefined)
  const [under, setParent] = React.useState(""), parent = foldersOn ? "" : under
  const [offer, setOffer] = React.useState<{ id: string; title?: string }[]>([])
  const [adopt, setAdopt] = React.useState(false)
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [done, setDone] = React.useState<string | null>(null) // made, but a chat could not move: Create becomes Open
  const nameRef = React.useRef<HTMLInputElement>(null)
  const browseRef = React.useRef<HTMLButtonElement>(null)
  const lastPick = React.useRef<string | undefined>(undefined) // an older folder's answer never names its chats for a newer pick
  const others = linked === undefined ? [] : projects.filter((p) => p.work?.kind !== "p9" && p.work?.folder === linked)

  const pick = async () => {
    const f = await store.pickDir("Choose a folder on the server", "Folder", "project") // a phone's walk, too: not its chat's "Start chat in"
    if (f === null) setErr("Pick a folder inside the workspace.")
    return typeof f === "string" ? f : undefined
  }
  const pickLinked = async () => {
    const f = await pick(); if (f === undefined) return
    setErr(""); setLinked(f); setAdopt(false); setOffer([]); lastPick.current = f
    const listed = new Set(chats.filter((c) => !c.archived && !c.projectId).map((c) => c.id))
    const r = await store.startedIn(f)
    if (lastPick.current !== f) return
    setOffer(r?.status === 200 ? (r.body?.conversations ?? []).filter((c: { id: string; project?: string | null }) => !c.project && listed.has(c.id)) : [])
  }
  const pickParent = async () => { const f = await pick(); if (f !== undefined) { setErr(""); setParent(f) } }

  const submit = async () => {
    if (done) return made(done)
    const n = name.trim(), x = newProjectWork({ name: n, where: w, linked, parent })
    if (x.why) { setErr(x.why); return (n ? browseRef : nameRef).current?.focus() }
    setBusy(true)
    try {
      const r = await store.createProject({ name: n, about: about.trim(), work: x.work })
      if (r?.body?.error === "machine-away") return setErr(`The project was not made. ${r.body.detail}`)
      if (r?.status !== 201) return setErr(ERR[r?.body?.error as keyof typeof ERR] || "P9 could not make the project (" + (r?.body?.error || r?.status || "no answer") + ").")
      const id: string = r.body.project.id
      let left = 0, why = ""
      if (w === "linked" && adopt) for (const c of offer) {
        const no = await store.chatAction(c.id, "move", id)
        if (no) { left++; why = no === "not-found" ? "unknown-conversation" : no }
      }
      if (left) { setDone(id); return setErr(leftLine(n, left, why, (it: string) => `Move ${it} from its row's menu.`)) }
      made(id)
    } finally { setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <DialogContent data-slot="new-project" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <form noValidate onSubmit={(e) => { e.preventDefault(); void submit() }} className="contents">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
            <DialogTitle>New project</DialogTitle>
            <label className="flex flex-col gap-1 text-sm">Name
              <Input ref={nameRef} name="name" placeholder="Holiday cards" maxLength={120} autoComplete="off" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">What it is about
              <Textarea name="about" placeholder="One or two lines: what this project is for" maxLength={4000} rows={2} value={about} onChange={(e) => setAbout(e.target.value)} />
            </label>
            <fieldset role="radiogroup" className="flex min-w-0 flex-col gap-2">
              <legend className="mb-1 text-sm">Where does the work happen?</legend>
              {foldersOn && <p className="text-xs text-muted-foreground">{`The project is made on ${foldersOn}, where the open chat is. To choose a folder, make it in P9 on ${foldersOn}. Its folders can't be shown here.`}</p>}
              {PLACES.filter(([k]) => !foldersOn || k !== "linked").map(([k, title, line]) => (
                <div key={k} className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-2.5">
                  <Button type="button" variant="ghost" role="radio" aria-checked={w === k} aria-label={title} onClick={() => { setW(k); setErr("") }}
                    className="h-auto justify-start gap-2 whitespace-normal p-0 text-left hover:bg-transparent">
                    <span aria-hidden="true" className={"mt-1 size-3.5 shrink-0 self-start rounded-full border " + (w === k ? "border-4 border-primary" : "border-input")} />
                    <span className="flex flex-col"><b className="text-sm font-medium">{title}</b><small className="text-xs font-normal text-muted-foreground">{foldersOn && k === "new" ? `P9 makes the folder in the workspace on ${foldersOn}.` : line}</small></span>
                  </Button>
                  {w === k && k !== "p9" && (
                    <div className="flex min-w-0 flex-col gap-1.5 pl-6 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-2">
                        <span data-show={k} className="min-w-0 truncate font-mono">{k === "linked" ? (linked === undefined ? "" : whereOf(linked)) : (parent ? parent + "/" : "") + slug(name)}</span>
                        {!foldersOn && <Button ref={k === "linked" ? browseRef : undefined} type="button" variant="outline" size="sm" className="ml-auto shrink-0" onClick={() => void (k === "linked" ? pickLinked() : pickParent())}>
                          {k === "linked" ? "Browse…" : "Change parent…"}
                        </Button>}
                      </span>
                      {k === "linked" && others.length > 0 && <span>{sharedLine(others)}</span>}
                      {k === "linked" && offer.length > 0 && (
                        <label className="flex items-start gap-2 text-foreground"><Checkbox checked={adopt} onCheckedChange={(v) => setAdopt(!!v)} className="mt-0.5" />{startedLabel(offer)}</label>
                      )}
                      <span>{QUIET}</span>
                    </div>
                  )}
                </div>
              ))}
            </fieldset>
            {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
              <Button type="submit">{done ? "Open the project" : "Create project"}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
