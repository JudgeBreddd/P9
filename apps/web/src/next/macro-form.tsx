// The add/edit macro form on /next (the old screen's macro-form.mjs macroForm). NextApp loads it lazily, on the
// first New or edit. The rules, words and fields are macro-rules.mjs's, shared with the old form; the daemon checks again.
import * as React from "react"
import {
  BoltIcon, CheckIcon, CopyIcon, ExternalLinkIcon, FilesIcon, HistoryIcon, PencilIcon, PlayIcon, SearchIcon, SendIcon,
  SettingsIcon, TerminalIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { canonKey } from "../../../../packages/protocol/index.mjs"
import { ICONS, SWITCHES, argsText, FORM_WHY, macroWhy, macroFields } from "../macro-rules.mjs"

export type Macro = { id: string; rev: string; name: string; kind: "command" | "prompt"; command?: string; text?: string; icon?: string; key?: string; url?: string; args?: unknown[]; settle?: boolean; openPreview?: boolean }
export type MacroProject = { id: string; name: string; macros: Macro[] }
export type MacroAnswer = { status: number; body?: any }

const ICON: Record<string, typeof PlayIcon> = { play: PlayIcon, bolt: BoltIcon, term: TerminalIcon, send: SendIcon, check: CheckIcon, files: FilesIcon,
  search: SearchIcon, history: HistoryIcon, edit: PencilIcon, copy: CopyIcon, ext: ExternalLinkIcon, gear: SettingsIcon }
const SAYS: Record<string, string> = { settle: "stops running when the chat settles" }

// project: the chat's project as the form opened on it; macro: the one to edit (null: a new one). saved(m, said): after a
// save (m, and the words for a role it took from another macro) or a delete (null); run(m): Save and run's run.
export default function MacroForm({ project, macro, save, remove, saved, run, close }: {
  project: MacroProject
  macro: Macro | null
  save: (id: string, rev: string | undefined, fields: object) => Promise<MacroAnswer>
  remove: (id: string, rev: string) => Promise<MacroAnswer>
  saved: (m: Macro | null, said: string) => void
  run: (m: Macro) => void
  close: () => void
}) {
  const m = macro ?? ({ kind: "command" } as Partial<Macro>)
  const [id] = React.useState(() => macro?.id ?? crypto.randomUUID())
  const [name, setName] = React.useState(m.name ?? "")
  const [icon, setIcon] = React.useState(m.icon ?? "")
  const [icons, setIcons] = React.useState(false)
  const [kind, setKind] = React.useState<"command" | "prompt">(m.kind ?? "command")
  const [key, setKey] = React.useState(m.key ? canonKey(m.key) : "")
  const [body, setBody] = React.useState((m.kind === "prompt" ? m.text : m.command) ?? "")
  const [url, setUrl] = React.useState(m.url ?? "")
  const [inputs, setInputs] = React.useState(argsText(m.args))
  const [sw, setSw] = React.useState<Record<string, boolean>>(() => Object.fromEntries(SWITCHES.map(([k]: string[]) => [k, !!m[k as keyof Macro]])))
  const [err, setErr] = React.useState("")
  const [asking, setAsking] = React.useState(false)
  // While Save, Save and run or Delete is out the form is shut (every field off, Escape and outside clicks refused), so the
  // answer meets the form that asked and nothing typed meanwhile is lost.
  const [busy, setBusy] = React.useState(false)
  const others = project.macros.filter((x) => x.id !== id)
  const switches: Record<string, boolean> = { ...sw, openPreview: !!url.trim() && sw.openPreview }
  const takes = switches.settle ? others.filter((x) => x.settle).map((x) => `“${x.name}” ${SAYS.settle}.`) : []
  const edit = <T,>(set: (v: T) => void) => (v: T) => { setErr(""); set(v) }
  const Ico = ICON[icon] ?? (kind === "prompt" ? SendIcon : PlayIcon)

  const send = async (go: () => Promise<MacroAnswer>, fail: string) => {
    setBusy(true)
    const r = await go().finally(() => setBusy(false))
    if (r.status === 200) return r.body
    setErr((FORM_WHY as Record<string, string>)[r.body?.error] ?? `${fail} (${r.body?.error || r.status}).`)
    return null
  }
  const doSave = async () => {
    if (busy) return null
    // ponytail: P9's own keys and other macros' are checked; /next has no command registry yet, so its commands' keys are not.
    const x = macroFields({ name, kind, body, icon, key, url, switches, inputs }), no = macroWhy(x, others)
    if (no) { setErr(no); return null }
    const ok = await send(() => save(id, macro?.rev, x), "Not saved")
    if (!ok) return null
    const said = (ok.released ?? []).map((g: { name: string; roles: string[] }) => `“${g.name}” ${g.roles.map((k) => SAYS[k]).join(" and ")}.`).join(" ")
    saved(ok.macro, said)
    close()
    return ok.macro as Macro
  }
  // The key box takes the press itself: no shortcut runs from it. Tab moves on and Escape closes the form, as anywhere.
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab" || e.key === "Escape") return
    e.preventDefault(); e.stopPropagation(); setErr("")
    if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.altKey && !e.metaKey) return setKey("")
    const c = canonKey(e.nativeEvent)
    if (c && (/(Ctrl|Alt|Meta)\+/.test(c) || /^(Shift\+)?F\d+$/.test(c))) setKey(c)
  }
  const doDelete = async () => {
    if (busy || !macro) return
    if (await send(() => remove(id, macro.rev), "Not deleted")) { saved(null, ""); close() } else setAsking(false)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <DialogContent data-slot="macro-form" showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
        <form noValidate onSubmit={(e) => { e.preventDefault(); void doSave() }} className="contents">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
            <DialogTitle>{macro ? "Edit macro" : "Add macro"}</DialogTitle>
            <DialogDescription>A command or prompt for every chat in <b>{project.name}</b>.</DialogDescription>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="icon-sm" aria-label="Icon" title="Icon" aria-expanded={icons} onClick={() => setIcons((v) => !v)}>
                <Ico className="size-4" />
              </Button>
              <Input name="name" maxLength={60} placeholder="Name" aria-label="Name" autoComplete="off" autoFocus value={name} onChange={(e) => edit(setName)(e.target.value)} />
              <Button type="button" variant="outline" size="sm" data-slot="macro-save-run" title="Save and run it in this chat"
                onClick={async () => { const s = await doSave(); if (s) run(s) }}>
                <PlayIcon className="size-3.5" />Save and run
              </Button>
            </div>
            {icons && (
              <ToggleGroup aria-label="Icon" size="sm" variant="outline" className="flex-wrap" value={[icon]}
                onValueChange={(v: string[]) => { setIcon(v[0] ?? ""); setIcons(false) }}>
                {["", ...ICONS].map((k: string) => {
                  const I = ICON[k] ?? (kind === "prompt" ? SendIcon : PlayIcon)
                  return <ToggleGroupItem key={k || "default"} value={k} aria-label={k || "Default"} title={k || "Default"}><I className="size-3.5" /></ToggleGroupItem>
                })}
              </ToggleGroup>
            )}
            <div className="flex flex-col gap-1 text-sm">
              <span>Kind</span>
              <ToggleGroup aria-label="Kind" size="sm" variant="outline" value={[kind]} onValueChange={(v: string[]) => v[0] && edit(setKind)(v[0] as "command" | "prompt")}>
                <ToggleGroupItem value="command">Command</ToggleGroupItem>
                <ToggleGroupItem value="prompt">Prompt</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <label className="flex flex-col gap-1 text-sm">Key
              <Input name="key" readOnly value={key} placeholder="Press a shortcut" onKeyDown={onKey} />
              <span className="text-xs text-muted-foreground">Ctrl, Alt or Meta with a letter or digit, or an F key. Backspace clears it. It works in this project's chats.</span>
            </label>
            <label className="flex flex-col gap-1 text-sm">{kind === "prompt" ? "Prompt" : "Command"}
              <Textarea name="body" maxLength={4000} rows={3} spellCheck={false} className="max-h-48" value={body} onChange={(e) => edit(setBody)(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">Preview URL
              <Input name="url" placeholder="http://localhost:5173" autoComplete="off" value={url} onChange={(e) => edit(setUrl)(e.target.value)} />
              <span className="text-xs text-muted-foreground">Optional. A page the command serves, on the machine it runs on.</span>
            </label>
            {kind === "command" && (
              <label className="flex flex-col gap-1 text-sm">Inputs
                <Textarea name="inputs" rows={2} spellCheck={false} className="max-h-24" placeholder={"PR number\nRow: G2 | G3"} value={inputs} onChange={(e) => edit(setInputs)(e.target.value)} />
                <span className="text-xs text-muted-foreground">Optional, up to 4, one per line: a label, or “Label: one | two” to pick from a list. P9 asks for them on each run and hands each to the command as its own argument, never as command text: use $1 to $4 or "$@" ($args in PowerShell).</span>
              </label>
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm">When it runs</legend>
              {SWITCHES.map(([k, b, s]: string[]) => (
                <label key={k} className="flex items-start justify-between gap-3 text-sm">
                  <span className="flex flex-col"><b className="font-medium">{b}</b><small className="text-xs text-muted-foreground">{s}</small></span>
                  <Checkbox name={k} checked={switches[k]} disabled={k === "openPreview" && !url.trim()} onCheckedChange={(v) => edit(setSw)({ ...sw, [k]: !!v })} />
                </label>
              ))}
            </fieldset>
            {takes.length > 0 && <p data-slot="macro-roles" className="text-xs text-muted-foreground">Saving this: {takes.join(" ")}</p>}
            {err && <p role="alert" data-slot="macro-form-err" className="text-sm text-destructive">{err}</p>}
            <DialogFooter>
              {asking ? (
                <>
                  <span className="mr-auto self-center text-sm">Delete “{m.name}”? It goes from every chat in this project.</span>
                  <Button type="button" variant="ghost" size="sm" autoFocus onClick={() => setAsking(false)}>Keep it</Button>
                  <Button type="button" variant="destructive" size="sm" onClick={doDelete}>Delete macro</Button>
                </>
              ) : (
                <>
                  {macro && <Button type="button" variant="ghost" size="sm" className="mr-auto text-destructive" onClick={() => setAsking(true)}>Delete</Button>}
                  <Button type="button" variant="ghost" size="sm" onClick={close}>Cancel</Button>
                  <Button type="submit" size="sm">Save</Button>
                </>
              )}
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  )
}
