// Settings > Your machines > Link a machine: the person's own computers on the tailnet, and the link P9 makes to one over
// ssh (apps/server/link-over-ssh.mjs), read by polling. Where ssh can't do it, your-machines.tsx asks with the 6-digit code.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { installWhy, keyChanged, needNames } from "../remote-words.mjs"
import { saidOf, StepCard, STEPS } from "./private-address"
import { Row } from "./settings"

export type Machine = { name: string; address: string; host: string; os: "linux" | "windows" | "macos"; online: boolean; older: boolean }
export type Tailnet = { suffix: string | null; machines?: Machine[]; error?: string; link?: string }
export type Job = {
  phase: string; host: string; name?: string; error?: string; ago?: number; line?: string; turns?: number; where?: "here" | "there"; link?: string; command?: string
  need?: string[]; why?: string; tail?: string; server?: string; version?: string; by?: string; temporary?: boolean; knownHosts?: { file: string; line: number }
  failedAt?: string; code?: string; unlinked?: boolean; updating?: boolean; slim?: boolean; address?: string; user?: string
}
type Start = { ssh: string; password?: string; update?: true; with?: string[] }

const p9 = () => (window as { p9?: { chat?: (action: string, body?: unknown) => Promise<{ status: number; body?: any }>; openLink?: (href: string) => Promise<unknown> } }).p9
const ask = (body: unknown) => Promise.resolve(p9()?.chat?.("machineLink", body)).catch(() => null)
const RUNNING = new Set(["connecting", "installing", "updating", "address", "linking"])
const RECENT_MS = 10 * 60_000
const SYSTEM = { linux: "Linux", windows: "Windows", macos: "macOS" }
export const running = (job: Job | null) => !!job && RUNNING.has(job.phase)
// What ssh was given may be user@host.
export const hostOf = (job: Job) => job.host.replace(/^.*@/, "")
export const nameOf = (job: Job) => job.name ?? hostOf(job).split(".")[0]

// The machine refused the login with this machine's keys: another user name may be all it needs.
export const nameCan = (job: Job) => job.phase === "failed" && job.error === "ssh-refused"
// ssh itself could not do it, so the 6-digit code still can. A changed host key is not one: that stops the link.
const NO_SSH = /^(ssh-(refused|jump-password|key-needed|failed|missing)|server-.+|no-p9-there|mac-not-found)$/
export const codeCan = (job: Job) => job.phase === "failed" && NO_SSH.test(job.error ?? "")
// A P9 that answers with a code is there, so a reason that says P9 was not found does not stand beside it.
export const whyByCode = (job: Job) => /^(no-p9-there|mac-not-found)$/.test(job.error ?? "") ? undefined : linkWhy(job, true)
export const requestFailed = (name: string, reasonOnly = false) =>
  `P9 could not request a link from ${name}.` + (reasonOnly ? "" : " Check that P9 is running there and that the address and port match Private HTTPS address in Settings, then try again.")

// Where ssh can't reach the P9 there, or there is none it can install: the way round needs nothing from this machine.
const addThere = (name: string) => `Open P9 on ${name} and use Add this machine to my others.`

// A code can carry the reason while its approval instructions tell the user what to do next.
export const linkWhy = (job: Job, reasonOnly = false) => {
  const name = nameOf(job)
  const closing = job.failedAt === "approving" ? "approving the request" : job.failedAt === "completing" ? "finishing the link" : ""
  const prefix = closing ? `P9 stopped while ${closing} with ${name}. ` : ""
  // ENOENT: a file or program is missing on this machine, so advice about the other machine would point the wrong way.
  const here = job.code === "ENOENT" ? "P9 could not find a file or program it needs on this machine. Try again." : ""
  const advice = (reason: string, action: string) => reasonOnly ? reason : reason + " " + (here || action)
  const said: Record<string, string> = {
    "link-request-failed": requestFailed(name),
    "invalid-peer-response": closing ? `P9 could not verify the reply from ${name}. Update P9 there, then try again.` : requestFailed(name),
    "ssh-failed": `P9 could not open an SSH connection to ${name}`,
    "ssh-host-key-changed": keyChanged(hostOf(job), job.knownHosts), // the name ssh keeps the key under
    "ssh-refused": `${name} did not let P9 log in over SSH${job.user ? ` as ${job.user}` : ""}`,
    "ssh-jump-password": `Another machine on the way to ${name} asked for a password, and P9 gives yours only to ${name}`,
    "ssh-missing": `P9 needs an SSH client on this machine to connect to ${name}`,
    "ssh-key-needed": `${name} takes only an ssh key, and this machine has none for it`,
    "server-unreachable": `${name} does not answer over SSH`,
    "no-p9-there": advice(`P9 found no P9 on ${name}, and can install it over SSH only on Linux.`, addThere(name)),
    "mac-not-found": `P9 logged in to ${name}${job.user ? ` as ${job.user}` : ""}, but found no P9 running there for that user. ${addThere(name)}`,
    "windows-not-running": advice(`P9 on ${name} did not answer. On Windows it runs only while its user is signed in there, and SSH must log in as that user.`, "Sign in there. " + addThere(name)),
    "address-failed": advice(`P9 could not turn on private HTTPS on ${job.where === "here" ? "this machine" : name} while linking ${name}.`, "Check Tailscale there, then try again."),
    "install-failed": installWhy(name, { phase: "failed", error: job.why, tail: job.tail, need: job.need, server: job.server }),
    "already-there": installWhy(name, { phase: "already-there" }),
    "update-failed": advice(`Updating P9 on ${name} stopped.${job.why === "timed-out" ? " The update may still be running there." : job.why === "rolled-back" ? " P9 could not keep the new version." : ""}`, "Check the update there, then try again."),
    "self-link": `${name} is this machine.`,
    "other-machine": `Another machine answered at ${name}'s address, so P9 did not link it.`,
    "linked-elsewhere": `${name} says it is a machine you have linked already${job.address ? `, at ${job.address}` : ""}. If it is, unlink that one under Your machines, then press Try again.`,
    "peer-unreachable": `${name}'s private https address is on but does not answer yet. A new one can take a few minutes: press Try again then.`,
    "name-not-found": `P9 could not look up the name of ${name}'s private https address. Check that Tailscale is on on both machines, then press Try again.`,
    "too-many-pending": `Too many link requests are waiting on ${name}. Approve or refuse them there, or try again in 10 minutes.`,
    "removed-meanwhile": `A machine was removed while P9 was linking ${name}, so nothing was linked. Press Try again.`,
    "rate-limited": `${name} has had too many link requests. Try again in 5 minutes.`,
  }
  if (Object.hasOwn(said, job.error ?? "")) return prefix + said[job.error ?? ""]
  if (closing) return advice(prefix.trim(), "Check that P9 and Tailscale are running on both machines, then try again.")
  if (NO_SSH.test(job.error ?? "")) return `P9 on ${name} did not answer over SSH`
  if (job.failedAt === "linking") return here ? advice(requestFailed(name, true), here) : requestFailed(name, reasonOnly)
  if (job.failedAt === "address") return said["address-failed"]
  if (job.failedAt === "updating") return said["update-failed"]
  if (job.failedAt === "installing") return advice(`P9 stopped while installing on ${name}.`, "Check that the machine is online and has room to install P9, then try again.")
  return advice(`P9 stopped while connecting to ${name} over SSH.`, "Check that SSH can reach it, then try again.")
}

// The one job P9 runs. ended: it stopped or finished while this page was open; mine: it was started from here.
export function useSshLink(ended: (job: Job, mine: boolean) => void) {
  const [job, setJob] = React.useState<Job | null>(null)
  const mine = React.useRef(false), told = React.useRef(ended)
  told.current = ended
  React.useEffect(() => {
    void ask({ ssh: null }).then((r) => {
      const now = r?.status === 200 ? r.body as Job : null
      if (now?.host && (running(now) || !["done", "cancelled"].includes(now.phase) && (now.ago ?? 0) < RECENT_MS)) setJob((have) => have ?? now)
    })
  }, [])
  const going = running(job)
  React.useEffect(() => {
    if (!going) return
    let dead = false
    const timer = setInterval(async () => {
      const r = await ask({ ssh: null })
      if (dead || r?.status !== 200) return
      // P9 started again meanwhile and knows of no job.
      const now: Job = r.body.host ? r.body : { ...job, phase: "failed", error: "stopped" }
      setJob(now.phase === "cancelled" ? null : now)
      if (running(now)) return
      dead = true
      const was = mine.current
      mine.current = false
      told.current(now, was)
    }, 700)
    return () => { dead = true; clearInterval(timer) }
  }, [going]) // eslint-disable-line react-hooks/exhaustive-deps
  return {
    job, clear: () => setJob(null),
    // The next read says it stopped; one that got further meanwhile goes on.
    cancel: () => ask({ ssh: null, cancel: true }),
    // 'none': the P9 here is older and has no such link. 'refused': the name or the password can't be one.
    start: async (body: Start): Promise<"started" | "none" | "refused" | "no-answer"> => {
      const r = await ask(body)
      if (r?.status === 202) { mine.current = true; setJob(r.body as Job); return "started" }
      if (r?.status === 409) { setJob({ phase: "connecting", host: r.body?.host ?? body.ssh }); return "started" }
      return r?.status === 404 ? "none" : r?.status === 400 ? "refused" : "no-answer"
    },
  }
}

export function MachineList({ tailnet, linked, busy, where, pick, again }: {
  tailnet: Tailnet; linked: Set<string>; busy: boolean; where: string; pick: (m: Machine) => void; again: () => void
}) {
  const [older, setOlder] = React.useState(false)
  // An older P9 on this machine lists none.
  if (!tailnet.machines) return null
  if (tailnet.error) {
    return <StepCard step={tailnet.error} text={tailnet.error === "no-tailscale" ? "This machine needs Tailscale to find and link your other machines. Install it and sign in." : undefined} link={tailnet.link} where={where} again={again} />
  }
  const old = tailnet.machines.filter((m) => m.older)
  const shown = older ? tailnet.machines : tailnet.machines.filter((m) => !m.older)
  return (
    <div data-slot="machine-list" className="flex flex-col">
      {/* A linked one is not in the list when Tailscale tags it or another user owns it. */}
      {!tailnet.machines.length && !linked.size && <p className="py-2 text-xs text-muted-foreground">No other computer of yours is on this tailnet. Install Tailscale there and sign in with the same account.</p>}
      {shown.map((m) => (
        <Row key={m.address} title={m.name} note={`${SYSTEM[m.os]} · ${m.online ? "online" : m.older ? "not seen for 30 days" : "offline"}`}>
          {linked.has(m.address)
            ? <span className="text-xs font-medium text-success">Linked</span>
            : <Button size="sm" variant="outline" disabled={busy || !m.online} aria-label={"Link " + m.name} onClick={() => pick(m)}>Link</Button>}
        </Row>
      ))}
      {old.length > 0 && <Button size="sm" variant="ghost" className="self-start" aria-expanded={older} onClick={() => setOlder(!older)}>{older ? "Hide older" : `Show older (${old.length})`}</Button>}
    </div>
  )
}

// How far the link is, and what it needs. start: again with these; code: ask with the 6-digit code instead, when that can work.
export function LinkProgress({ job, where, start, code, cancel, dismiss }: { job: Job; where: string; start: (body: Start) => void; code?: () => void; cancel: () => Promise<unknown>; dismiss: () => void }) {
  const user = React.useRef<HTMLInputElement>(null), password = React.useRef<HTMLInputElement>(null)
  const [stopping, setStopping] = React.useState(false)
  // The name ssh logs in as, from the job: shown in the box, so a wrong one can be seen and changed.
  const login = job.user ?? (job.host.includes("@") ? job.host.replace(/@[^@]*$/, "") : "")
  const name = nameOf(job), again = () => start({ ssh: job.host })
  const byCode = code && <Button type="button" size="sm" variant="outline" onClick={code}>Use a code instead</Button>
  const close = <Button type="button" size="sm" variant="ghost" onClick={dismiss}>Dismiss</Button>
  const card = "my-2 flex flex-col gap-2 rounded-lg border border-border p-3 text-xs"
  if (running(job) || job.phase === "done") {
    const said: Record<string, string> = {
      connecting: `Connecting to ${name}…`,
      installing: `Installing P9 on ${name}. The first time takes a few minutes…`,
      updating: `Updating P9 on ${name}…` + (job.turns ? ` It waits for ${job.turns === 1 ? "a running turn" : job.turns + " running turns"} to finish.` : ""),
      address: "Turning on the private https address…",
      linking: `Linking ${name}…`,
      done: `Linked. This machine and ${name} trust each other now.` + (job.temporary ? ` P9 on ${name} is on Temporary, so the link works only while it runs. Always on keeps it.` : ""),
    }
    return (
      <div data-slot="machine-link-progress" data-phase={job.phase} role="status" className="flex items-center justify-between gap-3 py-2 text-xs">
        <span className="flex min-w-0 flex-col">
          <span className={job.phase === "done" ? "text-success" : ""}>{saidOf(said[job.phase], where)}</span>
          {/* A user name typed here is in no file, so ssh picks its own again the next time. */}
          {job.phase === "done" && job.host.includes("@") && <span className="text-muted-foreground">{saidOf(`SSH logged in as ${login}. To use that name every time, set User ${login} under Host ${hostOf(job)} in ~/.ssh/config on this machine.`, where)}</span>}
          {job.phase === "installing" && job.line && <span className="truncate font-mono text-muted-foreground">{job.line}</span>}
        </span>
        {job.phase === "done" && close}
        {(job.phase === "connecting" || job.phase === "updating") && <Button type="button" size="sm" variant="ghost" disabled={stopping} onClick={() => { setStopping(true); void cancel().then((r) => { if ((r as { status?: number } | null)?.status !== 202) setStopping(false) }) }}>{stopping ? "Stopping…" : job.phase === "updating" ? "Stop waiting" : "Cancel"}</Button>}
      </div>
    )
  }
  // keys: the user name alone, for a login with this machine's keys.
  const keys = nameCan(job)
  if (job.phase === "password" || keys) {
    return (
      <form data-slot={keys ? "machine-link-user" : "machine-link-password"} className={card} onSubmit={(e) => {
        e.preventDefault()
        // Read once and cleared: what was typed is in no React state.
        const typed = password.current?.value ?? "", as = user.current?.value.trim()
        if (!keys && !typed) return
        if (password.current) password.current.value = ""
        // Left as it was: the machine as it was given. Emptied: the name ssh picks by itself.
        start({ ssh: as === login ? job.host : as ? as + "@" + hostOf(job) : hostOf(job), ...(!keys && { password: typed }) })
      }}>
        <p role="status">{keys ? saidOf(`${linkWhy(job)}. Which user name is yours on ${name}? If that one is right, add this machine's ssh key there.`, where) : job.error === "wrong-password" ? `The user name or password did not work on ${name}.${login ? ` P9 tried ${login}.` : ""} Check both and try again.` : `No ssh key works on ${name} yet. Type your password there once; P9 does not keep it.`}</p>
        <div className="flex flex-wrap gap-2">
          <Input ref={user} aria-label={`User name on ${name}`} placeholder="User name there, if it is another" defaultValue={login} maxLength={64} autoComplete="off" spellCheck={false} autoFocus={keys} className="flex-1 basis-48" />
          {!keys && <Input ref={password} type="password" aria-label={`Password on ${name}`} placeholder="Password" maxLength={1024} autoComplete="off" autoFocus className="flex-1 basis-48" />}
        </div>
        <div className="flex flex-wrap gap-2"><Button type="submit" size="sm">Link</Button>{byCode}{close}</div>
      </form>
    )
  }
  if (job.phase === "step") {
    const text = job.error === "needs-admin" ? `${name} needs ${needNames(job.need) || "a few tools"} before P9 can run there, and only an admin can add ${job.need?.length === 1 ? "it" : "them"}.` + (job.command ? ` Run this once in a terminal on ${name}:` : "")
      : STEPS[job.error ?? ""] ? undefined : `P9 could not turn on the private HTTPS address needed to link ${name}. Check Tailscale on ${job.where === "there" ? name : "this machine"}, then try again.`
    return <StepCard step={job.error ?? ""} text={text} link={job.link} command={job.command} where={job.where === "there" ? name : where} again={again}>{close}</StepCard>
  }
  if (job.phase === "old") {
    return (
      <div data-slot="machine-link-old" role="status" className={card}>
        <p>P9 on {name} is too old{job.version ? ` (v${job.version})` : ""}: update it {job.by === "hand" ? "there" : "first"}, then link.{job.by === "hand" ? "" : job.slim ? " It is on Temporary now. Update and link installs P9 there to run all the time (Always on)." : " The update waits for running turns there to finish."}</p>
        <div className="flex flex-wrap gap-2">{job.by === "hand" ? <Button size="sm" variant="outline" onClick={again}>Try again</Button> : <Button size="sm" onClick={() => start({ ssh: job.host, update: true })}>Update and link</Button>}{byCode}{close}</div>
      </div>
    )
  }
  return (
    <div data-slot="machine-link-failed" data-error={job.error} role="alert" className={card}>
      <p className="text-destructive">{job.error === "stopped" ? `P9 restarted while linking ${name}. Start a new link request.` : linkWhy(job).replace(/[.]?$/, ".")}{job.unlinked && ` The link ${name} had with this machine was ended first, so they are not linked now.`}</p>
      {job.tail && <pre className="max-h-32 overflow-auto font-mono whitespace-pre-wrap text-muted-foreground">{job.tail}</pre>}
      {job.code && <p data-slot="machine-link-failed-code" className="text-muted-foreground">Error code: {job.code}{job.failedAt ? ` (step: ${job.failedAt})` : ""}</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={again}>Try again</Button>{(codeCan(job) || job.error === "windows-not-running" || job.error === "link-failed") && byCode}{close}</div>
    </div>
  )
}
