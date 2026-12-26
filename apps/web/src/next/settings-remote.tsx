// Settings > Remote Connect on /next: the old screen's Remote group
// its Devices group and its Send files group (the data-xfer-limit rows).
// The limits are desktop settings (main's settings.xfer, checked by desktop/xfer.mjs before anything is copied), saved
// through settings.tsx's save like zoom. Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Row, Pick, settings, save, type SettingsAt } from "./settings"
import { chosenName, machineName } from "./machine"
import { noLocal } from "./keys.mjs"
import { ownChat, toLogin } from "./phone-chat.mjs"
import { LINKED_WINDOW, YourMachines } from "./your-machines"

const p9 = () => (window as any).p9
// The Send files limits (label, unit, most).
// The most of each is desktop/xfer.mjs XFER_LIMITS, which refuses past it whatever is saved.
const LIMITS: Record<string, [string, string, number]> = { fileMiB: ["Largest file to send", "MiB", 65536], files: ["Most files in one send", "files", 200000], sendGiB: ["Most data in one send", "GiB", 1024] }

// Main's p9:server with no args. host: the remote this window works on (null: this computer).
// self: this computer's hostname; names: the names chosen below ('' for this computer).
type Server = { host: string | null; connected: boolean; error?: string | null; hosts: string[]; remotes?: string[]; keep?: Record<string, boolean>; noKey?: string[]; openOn?: string | null; self?: string; names?: Record<string, string> }
// The same rule as main's (desktop/remote.mjs HOST); main checks again.
const HOST = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/
const KEEP: [string, string][] = [["", "Ask"], ["keep", "Always on"], ["stop", "Temporary"]]

// A machine's name, shown in its place on the Workspace card, its server menu and here; empty: its hostname. Saved when the
// box is left or Enter is pressed, as the Send files limits.
function NameBox({ host, s, saved }: { host: string; s: Server; saved: (names: Record<string, string> | null) => void }) {
  const now = chosenName(s, host), who = host ? host : "this computer"
  const commit = async (el: HTMLInputElement) => {
    const v = el.value.trim()
    if (v === now) { el.value = now; return }
    const r = await p9().remotes("name", host, v).catch(() => null)
    saved(r?.names ?? null)
    if (r) dispatchEvent(new Event("p9:machine-names")); else el.value = now
  }
  return <Input aria-label={"Name for " + who} placeholder={host ? host : s.self || "Name"} key={now} defaultValue={now} maxLength={64} autoComplete="off" spellCheck={false} className="w-40"
    onBlur={(e) => void commit(e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") void commit(e.currentTarget) }} />
}

// The remotes added here, then the Host aliases of ~/.ssh/config. Connect and Use this computer: main reloads the window
// onto the chosen P9, so nothing here draws again. The setup wizard's welcome shows these rows too.
export function Remote() {
  const [s, setS] = React.useState<Server | null>(null)
  const [name, setName] = React.useState("")
  const [err, setErr] = React.useState("")
  // The remote whose key offer was just armed: its row says what happens next, as nothing else changes until then.
  const [keyArmed, setKeyArmed] = React.useState("")
  React.useEffect(() => { p9()?.server?.().then(setS, () => {}) }, [])
  if (!s || !p9()?.remotes) return null
  const { host, connected, error, hosts = [], remotes = [], keep = {}, noKey = [] } = s, all = [...new Set([...remotes, ...hosts])]
  const named = (h: string) => machineName(s, h)
  const note = host ? (connected ? "This window works on " + named(host) + ". Chats there keep running when you switch or quit." : "Connecting to " + named(host) + (error ? " (" + error + ")" : "") + ".")
    : all.length && noLocal() ? "Connect to a remote to work on its P9 over ssh."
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
    if (r) { setS(x => x && { ...x, noKey: r.noKey }); setKeyArmed(h); setErr("") } else setErr("Not saved: P9 did not take it. Try again in a moment.")
  }
  // Open P9 on: kept by main (p9-server.json openOn), read the next time P9 starts. null: where it was last; "": this computer.
  const openOn = s.openOn ?? null, at = openOn == null ? "last" : openOn === "" ? "local" : openOn
  const places = [...new Set([...all, ...(openOn ? [openOn] : [])])]
  const openOnNow = async (v: string) => {
    const r = await p9().remotes("open-on", v === "last" ? null : v === "local" ? "" : v).catch(() => null)
    if (r) { setS(x => x && { ...x, openOn: r.openOn }); setErr("") } else setErr("Not saved. P9 will open where it did before.")
  }
  const nameSaved = (names: Record<string, string> | null) => { if (names) { setS(x => x && { ...x, names }); setErr("") } else setErr("Not saved: P9 did not take the name. Try again in a moment.") }
  return (
    <div data-slot="settings-remote" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground"
        title={"Remote mode: chat, Bento, the terminal and Dev Focus use the P9 on another machine, through one ssh tunnel that forwards its socket. " + (noLocal() ? "" : "This computer's P9 keeps running, and Use this computer goes back. ") + "If ssh needs a password, P9 asks for it in its own window and can add its own key so it stops asking. " + (noLocal() ? "" : "Folder pickers, Open in VS Code and Repair stay on this computer.")}>Remote</span>
      <p className="pb-1 text-xs text-muted-foreground">{note}</p>
      {!noLocal() && <Row title={"This computer" + (chosenName(s, "") ? " (" + named("") + ")" : "")} note={s.self ? "Hostname " + s.self : undefined}>
        <NameBox host="" s={s} saved={nameSaved} />
      </Row>}
      {all.map(h => (
        <Row key={h} title={named(h)} note={(named(h) !== h ? h + " · " : "") + (remotes.includes(h) ? "Added here" : "From ~/.ssh/config") + (keyArmed === h && !noKey.includes(h) ? " · P9 offers its key at your next password login" : "")}>
          <NameBox host={h} s={s} saved={nameSaved} />
          {p9().remoteKeepSetting && <Pick label={"P9 on " + h + " when you disconnect"} value={keep[h] === true ? "keep" : keep[h] === false ? "stop" : ""} choices={KEEP} off={false} change={v => keepNow(h, v)} />}
          {noKey.includes(h) && p9().sshKeySetting && <Button variant="ghost" size="sm" title={"After the next password login to " + h + ", P9 asks again whether to add its own key"} onClick={() => keyAgain(h)}>Offer a P9 key again</Button>}
          {h === host ? <span className="text-xs text-muted-foreground">{connected ? "Connected" : "Connecting…"}</span>
            : <Button variant="outline" size="sm" aria-label={"Connect to " + h} onClick={() => p9().server(h)}>Connect</Button>}
          {remotes.includes(h) && h !== host && <Button variant="ghost" size="sm" aria-label={"Remove " + h} onClick={() => remotesNow("remove", h)}>Remove</Button>}
        </Row>
      ))}
      {"openOn" in s && <Row title="Open P9 on" note="Applies the next time P9 starts. This machine only.">
        <Pick label="Open P9 on" value={at} choices={[["last", "Where it was last"], ...(noLocal() ? [] : [["local", "This computer"] as [string, string]]), ...places.map(h => [h, named(h)] as [string, string])]} off={false} change={openOnNow} />
      </Row>}
      <form className="flex items-center gap-2 py-2" onSubmit={add}>
        <Input id="remote-add" value={name} onChange={e => setName(e.currentTarget.value)} placeholder="Host name or user@address" aria-label="Remote to add" maxLength={253} autoComplete="off" spellCheck={false} className="flex-1" />
        <Button type="submit">Add remote</Button>
      </form>
      {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
      {host && !noLocal() && <div className="flex justify-end py-2"><Button variant="outline" onClick={() => p9().server(null)}>Use this computer</Button></div>}
    </div>
  )
}

// Phone enrollments waiting for approval, and the devices signed in (the daemon's /devices routes), in the window and on a
// signed-in phone. self: the device asking, so the phone in your hand is named, and a linked machine's window only reads
// (its answer has no enrollment ids).
// ponytail: polling, not a pushed event; one small socket request every 5 s while the page is open.
type Device = { id: string; name: string; state: string; created: number; via?: string | null }
type Enroll = { id?: string; name: string; state: string; code: string; expires: number }
const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
// turned: goes up when the private https address above is turned on or off, so the list never says the old state.
export function Devices({ turned }: { turned?: number }) {
  const [chat] = React.useState(ownChat)
  const [r, setR] = React.useState<{ status: number; body?: { devices?: Device[]; enrollments?: Enroll[]; self?: string } } | null | undefined>(undefined)
  const [where, setWhere] = React.useState("this P9")
  const [note, setNote] = React.useState("")
  const seq = React.useRef(0)
  const load = React.useCallback(() => {
    const mine = ++seq.current // a newer ask (Refresh, a press, the timer) owns the list
    chat?.("devices", {}).catch(() => null).then((x: any) => { if (mine === seq.current) setR(x) })
  }, [chat])
  React.useEffect(() => {
    p9()?.server?.().then((x: Server) => { if (x?.host) setWhere("P9 on " + x.host) }, () => {})
    load(); const t = setInterval(load, 5000)
    return () => { clearInterval(t); seq.current++ }
  }, [load, turned])
  if (!chat) return null
  const act = async (d: { name: string }, ask: () => Promise<{ status: number }>) => {
    const done = await ask().catch(() => null)
    setNote(done?.status === 200 ? "" : `Not done for ${d.name}: P9 did not take it (it may have lapsed or been answered already). The list below is fresh.`)
    load()
  }
  const asks = r?.status === 200 ? r.body?.enrollments ?? [] : [], have = r?.status === 200 ? (r.body?.devices ?? []).filter(d => d.state !== "revoked") : []
  const self = r?.body?.self, reads = !!self?.startsWith("link:")
  const remove = async (d: Device) => {
    if (d.id !== self) return confirm(`Remove ${d.name}? It is signed out of every linked machine at once and has to ask again to come back. Remove it from Tailscale too to cut off any offline machine.`) && act(d, () => chat("deviceRemove", { id: d.id }))
    if (!confirm(`Remove ${d.name}? That is the device you are holding: it is signed out now, here and on every linked machine, and has to be approved again to come back.`)) return
    await act(d, async () => { const done = await chat("deviceRemove", { id: d.id }); if (done.status === 200) void toLogin(); return done })
  }
  return (
    <div data-slot="settings-devices" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground"
        title="Phones that asked to use this P9 over the network, and the ones signed in. Approve or remove one here or on a phone already signed in.">Devices</span>
      {r === undefined ? <p className="text-xs text-muted-foreground">Loading…</p>
        : r?.status === 404 ? <p className="text-xs text-muted-foreground">Phone access is off on {where}, so no phone can ask. Private https address, above, turns it on.</p>
        : r?.status !== 200 ? <p role="alert" className="text-xs text-destructive">{where} did not answer, so the devices are not shown. Try again in a moment.</p>
        : <>
          {reads && <p className="text-xs text-muted-foreground">{LINKED_WINDOW}</p>}
          {asks.length > 0 && <p className="pt-1 text-xs font-medium">Waiting for approval</p>}
          {asks.map(e => (
            <Row key={e.id ?? e.code} title={e.name} note={e.state === "approved" ? `Approved: waiting for the phone to finish, until ${at(e.expires)}` : `Code ${e.code} · asks until ${at(e.expires)}. Approve only if the phone shows this code.`}>
              {!reads && <div className="flex gap-2">
                {e.state === "pending" && <Button size="sm" aria-label={"Approve " + e.name} onClick={() => act(e, () => chat("deviceApprove", { id: e.id }))}>Approve</Button>}
                <Button variant="outline" size="sm" aria-label={"Refuse " + e.name} onClick={() => act(e, () => chat("deviceRefuse", { id: e.id }))}>Refuse</Button>
              </div>}
            </Row>
          ))}
          {have.length > 0 && <p className="pt-1 text-xs font-medium">Signed in</p>}
          {have.map(d => (
            <Row key={d.id} title={d.name} note={(d.id === self ? "This device · " : "") + (d.state === "locked" ? "Locked · " : "") + "Added " + new Date(d.created).toLocaleDateString() + (d.via ? " · via " + d.via : "")}>
              {!reads && <Button variant="ghost" size="sm" aria-label={"Remove " + d.name} onClick={() => void remove(d)}>Remove</Button>}
            </Row>
          ))}
          {!asks.length && !have.length && <p className="text-xs text-muted-foreground">No phones yet. Open {where}'s phone link on the phone; its request shows here.</p>}
        </>}
      <div className="flex items-center gap-2 py-2">
        {note && <p role="alert" className="flex-1 text-xs text-destructive">{note}</p>}
        <Button variant="outline" size="sm" className="ml-auto" onClick={load}>{r && r.status !== 200 && r.status !== 404 || r === null ? "Try again" : "Refresh"}</Button>
      </div>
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
  const [turned, setTurned] = React.useState(0)
  if (!p9()?.xferPlan && !p9()?.remotes && !ownChat()) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><YourMachines turned={() => setTurned((n) => n + 1)} /><Remote /><Devices turned={turned} /><SendFiles at={at} /></div>
}
