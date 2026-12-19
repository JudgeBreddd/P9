// Remote mode on /next: the connecting layer, the ssh and admin password windows, the window after connecting and the
// Keep note in the status bar, drawn from the status bar's own getStatus poll in the old screen's words (daemon-label.mjs).
// Loaded only once getStatus says mode: 'server', so a window on this computer never loads it.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { REMOTE_WHY, keyChanged, keyNeeded, KEY_SAID, lastLine, installWhy, keepLine, agentsLine, elapsed } from "../daemon-label.mjs"
import hole from "../black-hole.html?raw"
import "../styles/black-hole.css"

type Agent = string
type Install = { phase: "starting" | "running" | "done" | "failed" | "already-there" | "admin"; line?: string; tail?: string; error?: string; started?: number; need?: string[]; command?: string; server?: string }
type Keeping = { action: "keep" | "release"; phase: string; command?: string }
type SshAsk = { id: number; prompt: string; again?: boolean; dropped?: boolean }
export type RemoteStatus = {
  status: string; mode?: string; host?: string; error?: string; background?: boolean; slim?: boolean; ask?: boolean
  knownHosts?: { file: string; line: number }; install?: Install; sshAsk?: SshAsk; keyOffer?: { id: number }; keeping?: Keeping
  agentsAsk?: Agent[]; agentsCan?: { id: Agent; name: string }[]; agents?: { phase: "running" | "done" | "failed"; names: Agent[]; said?: string[]; error?: string }
}
type Answer = { ok?: boolean; error?: string }
type Bridge = {
  server?: (host: string | null) => Promise<unknown>; sshAnswer?: (answer: string | null) => Promise<unknown>
  remoteAdmin?: (password: string) => Promise<Answer>; remoteKeep?: (yes: boolean, remember: boolean) => Promise<unknown>
  sshKey?: (yes: boolean, never: boolean) => Promise<Answer>; remoteAgents?: (names: Agent[] | null) => Promise<unknown>
}
type AdminAsk = { title: string; lead: string; need: string[]; command: string; ok: string; error: string }
type KeepAsk = { host: string; keep: boolean; offer: boolean; agents: boolean }

const WRONG = "That password did not work. Check it and try again."
const PERSON = /^ssh-(refused|cancelled|failed)$/
const RETRY = /^ssh-(refused|cancelled|failed|host-key-changed|key-needed)$/

export default function RemoteConnect({ status: r, ask }: { status: RemoteStatus; ask: () => void }) {
  const p9 = (window as unknown as { p9?: Bridge }).p9
  const host = r.host ?? "", ok = r.status === "ok", i = r.install, phase = i?.phase
  // The remote this window has shown connected; once shown, a slow or failed poll opens nothing (main reconnects on its own),
  // only a login that needs the person does.
  const shown = React.useRef("")
  const seen = React.useRef({ admin: "", ssh: 0, key: 0, keep: false, agents: false })
  const [layer, setLayer] = React.useState(false)
  const [retrying, setRetrying] = React.useState(false)
  const [ssh, setSsh] = React.useState<SshAsk | null>(null)
  const [admin, setAdmin] = React.useState<AdminAsk | null>(null)
  const [keep, setKeep] = React.useState<KeepAsk | null>(null)
  const [boxes, setBoxes] = React.useState({ remember: false, key: false, agents: [] as Agent[] })
  const [keySaid, setKeySaid] = React.useState("")
  const [noteBusy, setNoteBusy] = React.useState(false)
  // The password fields are not React state: what was typed is read once on submit, and the field goes with its window.
  const sshPw = React.useRef<HTMLInputElement>(null), adminPw = React.useRef<HTMLInputElement>(null)
  const adminSend = React.useRef<(pw: string) => void>(() => {})

  const askAdmin = (a: AdminAsk, send: (pw: string) => Promise<unknown>) => {
    adminSend.current = (pw) => void send(pw).then(ask, ask)
    setAdmin(a)
  }
  const openInstallAdmin = () => askAdmin({ title: "P9 needs a few tools on " + host, lead: "Only an admin can add them. Type your admin password and P9 adds them, then carries on:",
    need: i?.need ?? [], command: i?.command ?? "", ok: "Install", error: i?.error === "wrong-password" ? WRONG : "" }, (pw) => p9!.remoteAdmin!(pw))

  React.useEffect(() => {
    // Main stopped waiting for the password (the login timed out or ended): its window goes, and the layer comes back.
    if (ssh && r.sshAsk?.id !== ssh.id) setSsh(null)
    if (ok) {
      // The first answer in this window: the chat store's retry goes at once instead of waiting out its pause.
      if (shown.current !== host) dispatchEvent(new Event("p9:remote-up"))
      shown.current = host
      setLayer(false)
    } else if (shown.current !== host || !!r.sshAsk || PERSON.test(r.error ?? "")) {
      setLayer(true)
      // The set-up stopped at an admin step: the window opens once for each stop; Continue opens it again.
      const at = String(i?.started) + (i?.error ?? "")
      if (phase === "admin" && i?.command && p9?.remoteAdmin && seen.current.admin !== at) { seen.current.admin = at; openInstallAdmin() }
      if (r.sshAsk && r.sshAsk.id !== seen.current.ssh && p9?.sshAnswer) { seen.current.ssh = r.sshAsk.id; setSsh(r.sshAsk) }
    }
    if (!RETRY.test(r.error ?? "") && phase !== "failed" && phase !== "already-there") setRetrying(false)
    // One window after connecting: Temporary or Always on when that question is due; after a password login, the key
    // checkbox (ticked); on a slim Temporary P9, which agents to download there.
    if (!r.agentsAsk) seen.current.agents = false
    const keepDue = ok && !!r.ask && !seen.current.keep && !!p9?.remoteKeep
    const offer = ok && !!r.keyOffer && r.keyOffer.id !== seen.current.key && !!p9?.sshKey
    const agents = ok && !!r.agentsAsk && !seen.current.agents && !!p9?.remoteAgents
    if (!keep && (keepDue || offer || agents)) {
      if (keepDue) seen.current.keep = true
      if (offer) seen.current.key = r.keyOffer!.id
      if (agents) seen.current.agents = true
      setBoxes({ remember: false, key: false, agents: (r.agentsCan ?? []).map((a) => a.id).filter((n) => !!r.agentsAsk?.includes(n)) })
      setKeep({ host, keep: keepDue, offer, agents })
    }
  }, [r]) // eslint-disable-line react-hooks/exhaustive-deps

  // The ssh answer goes to main once: Connect sends what was typed, Cancel or Esc sends null (the login stops).
  const answerSsh = (send: boolean) => {
    if (!ssh) return
    const pw = sshPw.current?.value ?? ""
    if (sshPw.current) sshPw.current.value = ""
    setSsh(null)
    void p9?.sshAnswer?.(send ? pw || null : null).catch(() => {})
  }
  const answerAdmin = (send: boolean) => {
    if (!admin) return
    const pw = adminPw.current?.value ?? ""
    if (adminPw.current) adminPw.current.value = ""
    setAdmin(null)
    if (send && pw) adminSend.current(pw)
  }
  // v: the button pressed ('' for Esc). Esc stores nothing, so the next connect asks again; any button stores the boxes.
  const answerKeep = (v: "" | "yes" | "no" | "done") => {
    if (!keep) return
    setKeep(null)
    if (keep.agents && v) void p9?.remoteAgents?.(boxes.agents).finally(ask)
    if (keep.keep && (v === "yes" || v === "no")) void p9?.remoteKeep?.(v === "yes", boxes.remember).finally(ask)
    if (!keep.offer) return
    // Unticked, or Esc: adds nothing, and the no is remembered (Settings > Remote Connect offers it again).
    if (!v || !boxes.key) return void p9?.sshKey?.(false, true).catch(() => {})
    void (p9?.sshKey?.(true, false) ?? Promise.reject(new Error("no-bridge"))).catch(() => ({ error: "key-failed" })).then((a?: Answer) => {
      if (a?.ok) return
      setKeySaid((KEY_SAID[a?.error ?? ""] ?? "P9's key could not be added to HOST, so P9 asks for your password there next time").replaceAll("HOST", keep.host))
      setTimeout(() => setKeySaid(""), 30000)
    })
  }

  // The Keep note beside the daemon line: a failed key add, the agents downloading, or how P9 runs there.
  const agentLine = ok && !keySaid && r.agents ? agentsLine(host, r.agents) : null
  const line = !ok || !p9?.remoteKeep ? null : keySaid ? [keySaid, ""] : agentLine ?? keepLine(host, r.background, r.keeping, r.slim)
  // The button comes back with the first status after its call settles, also when that status changes nothing,
  // so it never shows its old words while main's answer is on its way.
  const flying = React.useRef(false)
  React.useEffect(() => { if (!flying.current) setNoteBusy(false) }, [r])
  const settle = () => { flying.current = false; ask() }
  const k = r.keeping
  const noteClick = agentLine ? () => { setNoteBusy(true); flying.current = true; void p9?.remoteAgents?.(r.agents?.names ?? []).finally(settle) }
    : (k?.phase === "refused" || k?.phase === "wrong-password") && k.command
    ? () => askAdmin({ title: "Make P9 always on for " + host, lead: "For P9 to keep running after you sign out, your account there needs one admin setting.",
      need: [], command: k.command!, ok: "Make it always on", error: k.phase === "wrong-password" ? WRONG : "" }, (pw) => p9!.remoteAdmin!(pw))
    : () => { setNoteBusy(true); flying.current = true; void p9?.remoteKeep?.(true, false).finally(settle) }

  const err = r.error ?? ""
  const busy = phase === "starting" || phase === "running" || phase === "done" || (err === "server-no-p9" && !i)
  const why = (r.sshAsk?.dropped ? "The connection to " + host + " dropped. No ssh key works there, so P9 needs your password to connect again." : "")
    || (err === "ssh-host-key-changed" ? keyChanged(host, r.knownHosts) : err === "ssh-key-needed" ? keyNeeded(host) : "")
    || (i ? installWhy(host, i) : REMOTE_WHY[err] ?? "Not connected yet (" + err + ")")
  const retry = RETRY.test(err) || phase === "failed" || phase === "already-there"
  const addKey = "type $env:USERPROFILE\\.ssh\\id_ed25519.pub | ssh " + host + " \"umask 077; mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys\""
  const code = "mt-1 block rounded-md border border-border bg-[oklch(0.12_0.02_262)] px-2.5 py-1.5 font-mono text-[12px] leading-snug break-all select-all"

  return (
    <>
      {line && (
        <span data-slot="keep-note" className="inline-flex min-w-0 shrink items-center gap-1.5 before:size-1.5 before:shrink-0 before:rounded-full before:bg-primary/70">
          <span role="status" title={line[0]} className="truncate">{line[0]}</span>
          {line[1] && !noteBusy && <Button type="button" variant="ghost" size="xs" onClick={noteClick}>{line[1]}</Button>}
        </span>
      )}
      {/* The connecting layer: the black hole, one plain line and the progress; only Try again and the admin step need the person.
          It steps aside while ssh asks for the password: a modal opened later hid the password window and its Connect. */}
      <Dialog open={layer && !ok && !ssh} onOpenChange={() => {}}>
        <DialogContent data-slot="connecting" showCloseButton={false}
          className="inset-0 top-0 left-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col items-center justify-center gap-3.5 rounded-none border-0 bg-[radial-gradient(90%_70%_at_50%_42%,oklch(0.18_0.06_275),#000_70%)] text-center text-[oklch(0.96_0.01_255)] ring-0 sm:max-w-none">
          <div className="mb-2.5" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hole }} />
          <DialogTitle className="text-xl font-medium tracking-wide">{(/^ssh-(host-key-changed|key-needed)$/.test(err) ? "Not connecting to " : shown.current === host ? "Reconnecting to " : "Connecting to ") + host}</DialogTitle>
          <DialogDescription role="status" aria-live="polite" className="max-w-[46ch] text-[oklch(0.76_0.03_262)]">{why}</DialogDescription>
          {err === "ssh-key-needed" && (
            <ol data-slot="conn-steps" className="mt-3 max-w-[min(72ch,90vw)] list-decimal space-y-2.5 pl-6 text-left text-[13px] leading-normal">
              <li>In PowerShell, make a key. Press Enter at each question; if it asks to overwrite, answer n: you already have one.<code className={code}>ssh-keygen -t ed25519</code></li>
              <li>Add it to <span>{host}</span>. Type your password there when asked; it is the last time.<code className={code}>{addKey}</code></li>
              <li>Press Try again.</li>
            </ol>
          )}
          {(phase === "admin" && !!i?.command && !!p9?.remoteAdmin || retry) && (
            <div className="mt-3 flex gap-2.5">
              {phase === "admin" && !!i?.command && !!p9?.remoteAdmin && <Button type="button" className="min-w-[16ch]" onClick={openInstallAdmin}>Continue</Button>}
              {retry && <Button type="button" disabled={retrying} onClick={() => { setRetrying(true); void p9?.server?.(host) }}>Try again</Button>}
            </div>
          )}
          {busy && (
            <div data-slot="conn-progress" className="mt-3 flex max-w-[46ch] items-center gap-2.5 text-[13px] text-[oklch(0.86_0.03_262)]">
              <span aria-hidden="true" className="size-3.5 flex-none animate-spin rounded-full border-2 border-[oklch(0.9_0.09_80/.25)] border-t-[oklch(0.9_0.09_80)]" />
              <span className="truncate">{phase === "done" ? "Ready" : phase === "running" ? lastLine(i?.line) || "Setting up" : "Starting P9"}</span>
              <span className="flex-none tabular-nums text-[oklch(0.7_0.03_262)]">{elapsed(i?.started)}</span>
            </div>
          )}
          {phase === "failed" && i?.tail && (
            <pre data-slot="conn-log" className="mt-3 max-h-[30vh] max-w-[min(72ch,90vw)] overflow-auto rounded-lg border border-border bg-[oklch(0.12_0.02_262)] px-3 py-2.5 text-left font-mono text-[12px] leading-snug whitespace-pre-wrap text-[oklch(0.82_0.03_262)]">
              {i.tail.split("\n").filter((l) => !l.startsWith("P9_")).join("\n")}
            </pre>
          )}
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void p9?.server?.(null)}>Use this computer instead</Button>
        </DialogContent>
      </Dialog>
      {/* Row 78: ssh's password for a remote with no key set up. */}
      <Dialog open={!!ssh} onOpenChange={(open) => { if (!open) answerSsh(false) }}>
        <DialogContent data-slot="ssh-ask" showCloseButton={false} className="sm:max-w-md">
          <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); answerSsh(true) }}>
            <DialogTitle>Password for {host}</DialogTitle>
            <DialogDescription>{(ssh?.dropped ? "The connection to " + host + " dropped. " : "") + "No ssh key works for " + host + ", so ssh needs your password to " + (ssh?.dropped ? "connect again." : "log in.")}</DialogDescription>
            <label className="grid gap-1.5 text-[13px] font-medium">{ssh?.prompt.trim().replace(/:$/, "")}
              <Input ref={sshPw} type="password" required autoFocus autoComplete="off" spellCheck={false} maxLength={1024} />
            </label>
            {ssh?.again && <p role="alert" className="text-xs text-destructive">{WRONG}</p>}
            <p className="text-xs text-muted-foreground">Used once to log in over ssh. Never saved, never shown in any log.</p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => answerSsh(false)}>Cancel</Button>
              <Button type="submit">Connect</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {/* Row I2: the admin password for one admin step there: what is missing and why, the exact command, then the field. */}
      <Dialog open={!!admin} onOpenChange={(open) => { if (!open) answerAdmin(false) }}>
        <DialogContent data-slot="admin-ask" showCloseButton={false} className="sm:max-w-md">
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); answerAdmin(true) }}>
            <DialogTitle>{admin?.title}</DialogTitle>
            <DialogDescription>{admin?.lead}</DialogDescription>
            {!!admin?.need.length && (
              <ul className="grid gap-1.5 text-[13px] leading-snug">
                {admin.need.map((n) => { const at = n.indexOf(":"); return <li key={n}><b className="mr-1.5 font-mono text-xs font-semibold">{at < 0 ? n : n.slice(0, at)}</b>{at < 0 ? "" : n.slice(at + 1).trim()}</li> })}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">With your password, P9 runs this as admin on {host}:</p>
            <pre tabIndex={0} aria-label="The command it runs as admin" className="max-h-[7.5em] overflow-auto rounded-md border border-border bg-muted px-2.5 py-2 text-xs leading-snug whitespace-pre-wrap break-all">{admin?.command}</pre>
            <label className="grid gap-1.5 text-[13px] font-medium">Admin password for your account on {host}
              <Input ref={adminPw} type="password" required autoFocus autoComplete="off" spellCheck={false} maxLength={1024} />
            </label>
            {admin?.error && <p role="alert" className="text-xs text-destructive">{admin.error}</p>}
            <p className="text-xs text-muted-foreground">Sent once over your ssh connection to sudo there. Never saved, never shown in any log.</p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => answerAdmin(false)}>Cancel</Button>
              <Button type="submit">{admin?.ok}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {/* After connecting: Temporary or Always on, the key checkbox, the agents to download there. */}
      <Dialog open={!!keep} onOpenChange={(open) => { if (!open) answerKeep("") }}>
        <DialogContent data-slot="keep-ask" showCloseButton={false} className="sm:max-w-lg">
          <DialogTitle>{keep?.keep ? "How should P9 run on " + keep.host + "?" : "Connected to " + keep?.host}</DialogTitle>
          {keep?.keep && <DialogDescription>Settings &gt; Remote Connect changes this later.</DialogDescription>}
          {keep?.keep && (
            <dl className="grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-md border border-border bg-card/70 px-3 py-2.5"><dt className="mb-1 text-[13px] font-semibold">Temporary</dt><dd className="text-xs leading-snug text-muted-foreground">P9 there runs while you are connected and stops a few minutes after you leave.</dd></div>
              <div className="rounded-md border border-border bg-card/70 px-3 py-2.5"><dt className="mb-1 text-[13px] font-semibold">Always on</dt><dd className="text-xs leading-snug text-muted-foreground">P9 there keeps running, so your phone can reach it and long tasks finish.</dd></div>
            </dl>
          )}
          {keep?.keep && <label className="flex items-center gap-2 text-xs"><Checkbox checked={boxes.remember} onCheckedChange={(v) => setBoxes({ ...boxes, remember: v })} /> Do not ask again for this machine</label>}
          {keep?.agents && (
            <div className="flex flex-wrap items-center gap-2 text-xs"><span>AI agents to download there:</span>
              {/* One box per catalog agent main says can be downloaded there (agentsCan). */}
              {(r.agentsCan ?? []).map(({ id: n, name }) => <label key={n} className="flex items-center gap-1"><Checkbox checked={boxes.agents.includes(n)} onCheckedChange={(v) => setBoxes({ ...boxes, agents: v ? [...boxes.agents, n] : boxes.agents.filter((a) => a !== n) })} /> {name}</label>)}
              <span className="text-muted-foreground">None: just the editor and terminal. Other agents have no download: install them on that machine yourself.</span>
            </div>
          )}
          {keep?.offer && <label className="flex items-center gap-2 text-xs"><Checkbox checked={boxes.key} onCheckedChange={(v) => setBoxes({ ...boxes, key: v })} /> Log in without a password next time</label>}
          <DialogFooter>
            {keep?.keep ? <>
              <Button type="button" variant="outline" onClick={() => answerKeep("no")}>Temporary</Button>
              <Button type="button" autoFocus onClick={() => answerKeep("yes")}>Always on</Button>
            </> : <Button type="button" autoFocus onClick={() => answerKeep("done")}>Done</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
