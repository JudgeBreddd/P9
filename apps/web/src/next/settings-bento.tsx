// Settings → Bento on /next: the old Mission Control page's files box,
// the rows of settings.json that Bento and the Chat Focus cards read. Same keys, text forms and Pick buttons; each row
// saves when it is left, and the daemon's checks are the rules (its refusal shows under the row).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Row } from "./settings"
import { ownCall } from "./phone-chat.mjs"
import { say } from "./say"
import { missionKeys, missionShown, missionValue } from "../mission-files.mjs"
import { WIZ_ERR } from "../wiz-err.mjs"

const p9 = () => (window as any).p9
// mission-files.mjs's tips name Mission Control, which /next does not have; the same tips for Bento.
const TIPS: Record<string, string> = {
  primary: "Folder of your main project, or a file that names it (for Bento's Main Project card and the Chat Focus Files pane).",
  registry: "JSON file listing your buttons, apps and pages (for Bento's buttons and its Apps and pages card).",
  waiting: "Folder of .md files, one for each thing waiting on you (for Bento's Waiting on you list and the chat cards).",
  scripts_root: "Full path of the folder your buttons and apps run in, and the one ~/workspace stands for. Empty: the workspace.",
  space: "JSON file with your own sections and buttons (Bento's board).",
  page_schemes: "Link types besides http and https that a Bento page may open, for example obsidian (a link of that type asks before it opens).",
  notes_roots: "Named folders of .md notes (for the notes a Bento section shows, by that name).",
}
type Files = Record<string, unknown>
type Answer = { status: number; body?: { settings?: Files; detail?: string; error?: string; folders?: string[]; machine?: string; grant?: string } }
const why = (r: Answer) => "Not saved: " + (r.body?.detail || (WIZ_ERR as Record<string, string[]>)[r.body?.error ?? ""]?.[0] || r.body?.error || r.status)

export default function BentoPage() {
  // undefined: still asking; null: P9 did not answer.
  const [files, setFiles] = React.useState<Files | null | undefined>(undefined)
  const [errs, setErrs] = React.useState<Record<string, string>>({})
  const [review, setReview] = React.useState<{ key: string; value: unknown; folders: string[]; machine: string; grant: string } | null>(null)
  const [reset, setReset] = React.useState(0)
  React.useEffect(() => {
    ownCall("missionFiles").then((r: Answer) => setFiles(r?.status === 200 ? r.body?.settings ?? {} : null), () => setFiles(null))
  }, [])
  const put = async (k: string, v: unknown, confirmed?: string) => {
    const r: Answer = await ownCall("saveMissionFiles", { [k]: v, ...(confirmed && { _confirm: confirmed }) })
      .catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }))
    if (r.body?.error === "folder-confirmation-required" && r.body.folders && r.body.machine && r.body.grant) {
      setReview({ key: k, value: v, folders: r.body.folders, machine: r.body.machine, grant: r.body.grant })
      return
    }
    if (r.status === 200) { setFiles(r.body?.settings ?? {}); setErrs((e) => ({ ...e, [k]: "" })) } else setErrs((e) => ({ ...e, [k]: why(r) }))
  }
  const pick = async (k: string, kind: string) => {
    const got = await p9().pickFolder(kind).catch(() => undefined)
    if (got === undefined) return
    if (got === null || got === "") return say({ kind: "bento-files", txt: WIZ_ERR[got === "" ? "pick-root" : "pick-outside"].join(" "), level: "warn" }, true)
    put(k, got)
  }
  if (files === undefined) return null
  if (files === null) return <p className="py-2 text-xs text-muted-foreground">P9 did not answer, so Bento's files are not shown. Open Settings again in a moment.</p>
  return (
    <div data-slot="bento-files" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground">Bento files</span>
      {(missionKeys() as [string, string, string][]).map(([k, name, kind]) => {
        const shown = missionShown(k, files[k]), leave = (text: string) => { if (text !== shown) put(k, missionValue(k, text)); else if (errs[k]) setErrs((e) => ({ ...e, [k]: "" })) }
        return (
          <Row key={k} title={name} note={errs[k] || TIPS[k]} bad={!!errs[k]}>
            {k === "notes_roots"
              ? <Textarea key={shown + reset} aria-label={name} aria-invalid={!!errs[k] || undefined} rows={2} maxLength={8000} spellCheck={false} className="w-72 font-mono text-xs"
                  defaultValue={shown} onBlur={(e) => leave(e.target.value)} />
              : <Input key={shown} aria-label={name} aria-invalid={!!errs[k] || undefined} title={shown} maxLength={400} autoComplete="off" spellCheck={false} className="w-72 font-mono text-xs"
                  defaultValue={shown} onBlur={(e) => leave(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur() }} />}
            {k === "notes_roots" && shown && <Button variant="outline" size="sm" onClick={() => put(k, files[k])}>Confirm folders</Button>}
            {p9()?.pickFolder && (kind ? <Button variant="outline" size="sm" aria-label={"Pick " + name} onClick={() => pick(k, kind)}>Pick</Button>
              : <Button variant="outline" size="sm" aria-hidden tabIndex={-1} className="invisible">Pick</Button>) /* an unseen Pick keeps the boxes in one column */}
          </Row>
        )
      })}
      {review && <Dialog open onOpenChange={(open) => { if (!open) { setReview(null); setReset((n) => n + 1) } }}>
        <DialogContent className="border-destructive">
          <DialogTitle className="text-destructive">Open all of {review.folders.join(", ")} on {review.machine}?</DialogTitle>
          <DialogDescription>Bento can list notes and make changes throughout these folders. P9 file views hide protected files.</DialogDescription>
          <DialogFooter>
            <Button variant="outline" autoFocus onClick={() => { setReview(null); setReset((n) => n + 1) }}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setReview(null); void put(review.key, review.value, review.grant) }}>Open folders</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
      <p className="py-2 text-xs text-muted-foreground">The old file is kept as settings.json.bak.</p>
    </div>
  )
}
