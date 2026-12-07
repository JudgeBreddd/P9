// Settings > Remote Connect on /next: the old screen's Remote group (settings-view.mjs serverRow, openOnRow and their wiring)
// and its Send files group (the data-xfer-limit rows).
// The limits are desktop settings (main's settings.xfer, checked by desktop/xfer.mjs before anything is copied), saved
// through settings.tsx's save like zoom. Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Row, Pick, settings, save, type SettingsAt } from "./settings"

const p9 = () => (window as any).p9
// files-view.mjs's XFER_SETTINGS (label, unit, most), copied: exporting it from there put an export in the startup code.
// The most of each is desktop/xfer.mjs XFER_LIMITS, which refuses past it whatever is saved.
const LIMITS: Record<string, [string, string, number]> = { fileMiB: ["Largest file to send", "MiB", 65536], files: ["Most files in one send", "files", 200000], sendGiB: ["Most data in one send", "GiB", 1024] }

// Main's p9:server with no args. host: the remote this window works on (null: this computer).
type Server = { host: string | null; connected: boolean; error?: string | null; hosts: string[]; remotes?: string[]; keep?: Record<string, boolean>; noKey?: string[]; openOn?: string | null }
// The same rule as main's (desktop/remote.mjs HOST); main checks again.
const HOST = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/
const KEEP: [string, string][] = [["", "Ask"], ["keep", "Always on"], ["stop", "Temporary"]]

// The remotes added here, then the Host aliases of ~/.ssh/config. Connect and Use this computer: main reloads the window
// onto the chosen P9, so nothing here draws again.
function Remote() {
  const [s, setS] = React.useState<Server | null>(null)
  const [name, setName] = React.useState("")
  const [err, setErr] = React.useState("")
  React.useEffect(() => { p9().server().then(setS, () => {}) }, [])
  if (!s || !p9()?.remotes) return null
  const { host, connected, error, hosts = [], remotes = [], keep = {}, noKey = [] } = s, all = [...new Set([...remotes, ...hosts])]
  const note = host ? (connected ? "This window works on " + host + ". Chats there keep running when you switch or quit." : "Connecting to " + host + (error ? " (" + error + ")" : "") + ".")
    : all.length ? "This window works on this computer. Connect to a remote to work on its P9 over ssh." : "No remotes yet. Add one below."
  const remotesNow = async (action: string, h: string) => {
    const r = await p9().remotes(action, h).catch(() => null)
    if (r) { setS(x => x && { ...x, remotes: r.remotes }); setErr("") } else setErr("Not saved: P9 did not take it. Try again in a moment.")
    return !!r
  }
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    const h = name.trim()
    if (!HOST.test(h)) return setErr("A remote is a Host name from ~/.ssh/config or user@address: letters, digits and . _ - @, starting with a letter or digit.")
    if (await remotesNow("add", h)) setName("")
  }
  const keepNow = async (h: string, v: string) => {
    const r = await p9().remoteKeepSetting(h, v === "keep" ? true : v === "stop" ? false : null).catch(() => null)
    if (r) setS(x => x && { ...x, keep: r.keep })
  }
  const keyAgain = async (h: string) => {
    const r = await p9().sshKeySetting(h).catch(() => null)
    if (r) setS(x => x && { ...x, noKey: r.noKey })
  }
  // Open P9 on: kept by main (p9-server.json openOn), read the next time P9 starts. null: where it was last; "": this computer.
  const openOn = s.openOn ?? null, at = openOn == null ? "last" : openOn === "" ? "local" : openOn
  const places = [...new Set([...all, ...(openOn ? [openOn] : [])])]
  const openOnNow = async (v: string) => {
    const r = await p9().remotes("open-on", v === "last" ? null : v === "local" ? "" : v).catch(() => null)
    if (r) { setS(x => x && { ...x, openOn: r.openOn }); setErr("") } else setErr("Not saved. P9 will open where it did before.")
  }
  return (
    <div data-slot="settings-remote" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground"
        title="Remote mode: chat, Mission Control, the terminal and Dev Focus use the P9 on another machine, through one ssh tunnel that forwards its socket. This computer's P9 keeps running, and Use this computer goes back. If ssh needs a password, P9 asks for it in its own window and can add its own key so it stops asking. Folder pickers, Open in VS Code and Repair stay on this computer.">Remote</span>
      <p className="pb-1 text-xs text-muted-foreground">{note}</p>
      {all.map(h => (
        <Row key={h} title={h} note={remotes.includes(h) ? "Added here" : "From ~/.ssh/config"}>
          {p9().remoteKeepSetting && <Pick label={"P9 on " + h + " when you disconnect"} value={keep[h] === true ? "keep" : keep[h] === false ? "stop" : ""} choices={KEEP} off={false} change={v => keepNow(h, v)} />}
          {noKey.includes(h) && p9().sshKeySetting && <Button variant="ghost" size="sm" title={"After the next password login to " + h + ", P9 asks again whether to add its own key"} onClick={() => keyAgain(h)}>Offer a P9 key again</Button>}
          {h === host ? <span className="text-xs text-muted-foreground">{connected ? "Connected" : "Connecting…"}</span>
            : <Button variant="outline" size="sm" aria-label={"Connect to " + h} onClick={() => p9().server(h)}>Connect</Button>}
          {remotes.includes(h) && h !== host && <Button variant="ghost" size="sm" aria-label={"Remove " + h} onClick={() => remotesNow("remove", h)}>Remove</Button>}
        </Row>
      ))}
      {"openOn" in s && <Row title="Open P9 on" note="Applies the next time P9 starts.">
        <Pick label="Open P9 on" value={at} choices={[["last", "Where it was last"], ["local", "This computer"], ...places.map(h => [h, h] as [string, string])]} off={false} change={openOnNow} />
      </Row>}
      <form className="flex items-center gap-2 py-2" onSubmit={add}>
        <Input value={name} onChange={e => setName(e.currentTarget.value)} placeholder="Host name or user@address" aria-label="Remote to add" maxLength={253} autoComplete="off" spellCheck={false} className="flex-1" />
        <Button type="submit">Add remote</Button>
      </form>
      {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
      {host && <div className="flex justify-end py-2"><Button variant="outline" onClick={() => p9().server(null)}>Use this computer</Button></div>}
    </div>
  )
}

function SendFiles({ at }: { at?: SettingsAt | null }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  const xfer = s?.xfer as Record<string, number> | undefined
  // Settings opened from a send's limit: that limit's box, focused once the page has drawn it.
  React.useEffect(() => { if (at && xfer) { const el = document.getElementById(at.id); el?.scrollIntoView({ block: "center" }); el?.focus() } }, [at, !!xfer])
  if (!p9()?.xferPlan || !xfer) return null
  // A typed value counts once it is left or Enter is pressed (the old screen's change event); out of range goes to the
  // nearest limit, and what is not a number puts the saved value back.
  const commit = (k: string, el: HTMLInputElement) => {
    const n = Math.round(Number(el.value))
    if (!el.value.trim() || !Number.isFinite(n)) { el.value = String(xfer[k]); return }
    const v = Math.min(LIMITS[k][2], Math.max(1, n))
    el.value = String(v)
    if (v !== xfer[k]) save({ xfer: { ...xfer, [k]: v } })
  }
  return (
    <div data-slot="settings-send-files" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground"
        title="Limits on one Send files to remote (the files panel's button): a send past one is refused before anything is copied, and the refusal names the limit.">Send files</span>
      {Object.entries(LIMITS).map(([k, [label, unit, max]]) => (
        <Row key={k} title={label} note={`${unit}, 1 to ${max.toLocaleString()}`}>
          <Input id={"xfer-" + k} aria-label={label} type="number" min={1} max={max} step={1} className="w-36" key={xfer[k]} defaultValue={xfer[k]}
            onBlur={(e) => commit(k, e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") commit(k, e.currentTarget) }} />
        </Row>
      ))}
    </div>
  )
}

export default function RemotePage({ at }: { at?: SettingsAt | null }) {
  if (!p9()?.xferPlan && !p9()?.remotes) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><Remote /><SendFiles at={at} /></div>
}
