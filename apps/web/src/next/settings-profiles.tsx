// Settings > Chat Focus on /next: the old screen's Provider profiles group.
// The daemon keeps the profiles (GET, POST and DELETE /profiles); the list is that daemon's own, whichever machine
// the open chat is on. reload: the live store reads it too after a change, so the New chat menu shows it at once. Loaded with the page, so startup carries none of it.
import * as React from "react"
import { useCantKeep } from "./cant-keep"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Row } from "./settings"
import { useOwnRunners } from "./own-runners"
import { liveCall } from "../live-call.mjs"
import { ownCall, ownChat } from "./phone-chat.mjs"

type Profile = { id: string; name: string; baseUrl: string; models: string[]; secret?: "key" | "command" | "none" }
const p9 = () => (window as any).p9
const SECRET = { key: "Key saved", command: "Key from a command", none: "No key yet" }
// ponytail: the old screen's own list and words, copied; the old screen goes when /next replaces it.
const PROVIDERS: [string, string, boolean][] = [["ollama.com", "https://ollama.com", true], ["openrouter.ai", "https://openrouter.ai", false]]
const NOT_SAVED = "Not saved. It needs a name, an http or https address with no sign-in or query in it, 1 to 20 model names (letters, digits and . _ : / @ + -), and a key without spaces."
const NO_ANSWER = "P9 did not answer, so this may or may not be saved. If it is not in the list, press Save again."
const NEW_URL = "The base URL changed, so the saved key is not sent to the new address. Type the key for it, or the command that prints it."
const INFO = "Another service that speaks Claude's API, for Claude chats: its models appear in the New chat menu beside Claude's own. A chat on a profile sends everything to that service, runs on the one model it was started on, and stays on this computer."
const http = (u: string) => /^http:/i.test(u.trim())
const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "")

function Field({ label, hint, children }: { label: string; hint: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 py-2">
      <span className="text-sm font-medium">{label}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
      {children}
    </label>
  )
}

function Form({ was, done, again }: { was: Profile | null; done: (saved: boolean) => void; again: () => unknown }) {
  const [name, setName] = React.useState(was?.name ?? "")
  const [url, setUrl] = React.useState(was?.baseUrl ?? "")
  const [models, setModels] = React.useState((was?.models ?? []).join("\n"))
  const [key, setKey] = React.useState("")
  const [command, setCommand] = React.useState("")
  useCantKeep(key || command || name !== (was?.name ?? "") || url !== (was?.baseUrl ?? "") || models !== (was?.models ?? []).join("\n") ? "the provider you are filling in" : null)
  const [note, setNote] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const save = async () => {
    const cmd = command.trim()
    const body = { ...(was && { id: was.id }), name: name.trim(), baseUrl: url.trim(), models: models.split("\n").map((m) => m.trim()).filter(Boolean), ...(key && { key }), ...(cmd && { command: cmd }) }
    // A saved key belongs to the address it was typed for: the daemon drops it when the address changes, so ask here.
    if (was && was.secret !== "none" && !key && !cmd && !same(body.baseUrl, was.baseUrl)) return setNote(NEW_URL)
    setBusy(true)
    setNote("")
    // An answer lost on the way is asked for again under the same operation ID, so one press never adds two.
    const r = await liveCall(ownChat(), "profileSave", body).then((x) => x.r, () => null)
    setBusy(false)
    if (!r?.status || r.status >= 500 || r.body?.error === "outcome-unknown") { setNote(NO_ANSWER); return void again() }
    if (r.status !== 200) return setNote(NOT_SAVED)
    done(true)
  }
  const open = (e: React.MouseEvent<HTMLAnchorElement>) => { if (!p9()?.openLink) return; e.preventDefault(); p9().openLink(e.currentTarget.href) } // a phone has no bridge: the link itself
  return (
    <div data-slot="profile-form" className="flex flex-col rounded-lg border p-3">
      <Field label="Name" hint="What the New chat menu calls it.">
        <Input aria-label="Name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Base URL" hint={<>
        The service's address for Claude's API. This service sees everything the chat sends.{" "}
        {PROVIDERS.map(([n, u, ok], i) => <React.Fragment key={n}>{i > 0 && ", "}<a href={u} target="_blank" rel="noreferrer" onClick={open} className="underline">{n}</a>{ok ? "" : " (not checked with P9)"}</React.Fragment>)}
      </>}>
        <Input aria-label="Base URL" maxLength={300} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
        {http(url) && <span role="alert" className="text-xs text-destructive">Not encrypted: anyone on the network path can read the chat and the key.</span>}
      </Field>
      <Field label="Models" hint="One per line, named as the service names them.">
        <Textarea aria-label="Models" rows={3} value={models} onChange={(e) => setModels(e.target.value)} />
      </Field>
      <Field label="Key" hint={(was ? "Empty keeps what is saved, unless the base URL changes: then type it again. " : "") + "P9 keeps it in one owner-only file and never shows it again."}>
        <Input aria-label="Key" type="password" autoComplete="off" maxLength={500} value={key} onChange={(e) => setKey(e.target.value)} />
      </Field>
      <Field label="Or a command that prints the key" hint={"Run at each chat start, without a shell: a program and its arguments, split on spaces." + (was?.secret === "command" ? " One is saved; empty keeps it." : "")}>
        <Input aria-label="Or a command that prints the key" autoComplete="off" maxLength={500} value={command} onChange={(e) => setCommand(e.target.value)} />
      </Field>
      <div className="flex items-center gap-2 pt-2">
        <span role="alert" className="flex-1 text-xs text-destructive">{note}</span>
        <Button variant="outline" size="sm" onClick={() => done(false)}>Cancel</Button>
        <Button size="sm" disabled={busy} onClick={save}>Save</Button>
      </div>
    </div>
  )
}

export default function Profiles({ reload }: { reload: () => unknown }) {
  const { profiles: read, failed, again } = useOwnRunners(), profiles: Profile[] = read ?? []
  const changed = () => Promise.all([again(), reload()])
  // null: no form; "new"; or the id being edited.
  const [form, setForm] = React.useState<string | null>(null)
  const [note, setNote] = React.useState("")
  if (!ownChat()) return null
  const was = form && form !== "new" ? profiles.find((p) => p.id === form) ?? null : null
  const remove = async (id: string) => {
    const r = await ownCall("profileRemove", { id }).catch(() => null)
    if (r?.status !== 200) return setNote("Not removed. P9 did not answer; try again in a moment.")
    setNote("")
    if (form === id) setForm(null)
    await changed()
  }
  return (
    <div data-slot="profiles" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={INFO}>Provider profiles</span>
      {profiles.map((p) => (
        <Row key={p.id} title={p.name} note={`${p.baseUrl}${http(p.baseUrl) ? " (not encrypted)" : ""} · ${p.models.join(", ")} · ${SECRET[p.secret ?? "none"] ?? ""}`}>
          <Button variant="outline" size="sm" onClick={() => { setForm(p.id); setNote("") }}>Edit</Button>
          <Button variant="outline" size="sm" onClick={() => remove(p.id)}>Remove</Button>
        </Row>
      ))}
      {note && <p role="alert" className="py-1 text-xs text-destructive">{note}</p>}
      {form
        ? <Form key={form} was={was} done={async (saved) => { setForm(null); if (saved) await changed() }} again={again} />
        : <Row title={profiles.length ? "" : read ? "None yet." : failed ? "P9 did not answer. Open Settings again to try once more." : "Reading from P9…"} note="Choose a profile in the chat's Agent picker.">
            <Button size="sm" onClick={() => { setForm("new"); setNote("") }}>Add a profile</Button>
          </Row>}
    </div>
  )
}
