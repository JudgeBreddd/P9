// One agent's sign-in, the same in the setup wizard's agents step and on the Usage page: signed in or not, Sign in (again)
// starting the agent's own sign-in, its page (a button that asks main to open it, or a link when the daemon handed a phone
// the checked address), the one-time code or the box for the pasted one, and Cancel.
import * as React from "react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export type SignInAgent = { id: string; short: string; account: string; signIn: string }
// url: true when main holds the page (the desktop), the checked address on a phone, null or false before it is known.
export type Login = { running?: boolean; url?: boolean | string | null; code?: string | null; unsupported?: boolean; exit?: number | null }
export type SignAct = "start" | "open" | "code" | "stop"

export function Row({ name, note, children }: { name: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="text-sm font-medium">{name}</span>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </span>
      {children}
    </div>
  )
}
export const Yes = ({ ok, good, bad }: { ok: boolean; good: string; bad: string }) => (
  <span className={"text-sm " + (ok ? "text-success" : "text-status-interrupted")}>{ok ? "✓ " + good : bad}</span>
)

export function AgentSignIn({ agent, signedIn, expired, login, busy, code, setCode, onSignIn, info, slot, children }: {
  agent: SignInAgent; signedIn: boolean; expired?: boolean; login?: Login; busy: boolean; code: string; setCode: (code: string) => void
  onSignIn: (what: SignAct) => void; info?: string; slot: string; children?: React.ReactNode
}) {
  const { id: a, short: n, account, signIn: kind } = agent
  const l = login || {}, ended = !signedIn && !l.running && l.exit !== null && l.exit !== undefined
  const device = kind === "device-code", external = kind === "external"
  return (
    <div data-slot={slot} data-agent={a} className="flex flex-col gap-1">
      <Row name={n} note={account}>
        {l.running ? <span className="text-xs text-muted-foreground">{device ? (l.code ? "" : "Getting a code…") : "Waiting for the browser…"}</span>
          : <Yes ok={signedIn} good="Signed in" bad={expired ? "Sign-in expired" : "Not signed in"} />}
        {!external && (l.running ? <>
          {typeof l.url === "string"
            ? <a className={buttonVariants({ size: "sm", variant: device ? "default" : "outline" })} href={l.url} target="_blank" rel="noopener noreferrer">Open the sign-in page</a>
            : l.url && <Button size="sm" variant={device ? "default" : "outline"} disabled={busy} onClick={() => onSignIn("open")}>{device ? "Open the sign-in page" : "Browser didn't open?"}</Button>}
          <Button size="sm" variant="outline" aria-label={"Cancel the " + n + " sign-in"} disabled={busy} onClick={() => onSignIn("stop")}>Cancel</Button>
        </> : <Button size="sm" variant={signedIn ? "outline" : "default"} aria-label={(ended ? "Retry the " + n + " sign-in" : (signedIn ? "Sign in again to " : "Sign in to ") + n)} disabled={busy} onClick={() => onSignIn("start")}>{ended ? "Retry" : signedIn ? "Sign in again" : "Sign in"}</Button>)}
      </Row>
      {l.running && device && l.code && <div className="flex items-center gap-3" data-slot="wiz-device-code"><span className="flex-1 text-xs text-muted-foreground">Your one-time code, for 15 minutes</span><code className="select-all font-mono text-lg font-semibold tracking-widest">{l.code}</code></div>}
      {l.running && !device && <div className="flex items-center gap-2">
        <Input aria-label="Sign-in code" placeholder="Paste the code from the browser" maxLength={512} autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        <Button size="sm" variant="outline" disabled={busy || !code.trim()} onClick={() => onSignIn("code")}>Send</Button>
      </div>}
      {l.running && info && <p className="text-xs text-muted-foreground">{info}</p>}
      {l.unsupported && !l.running ? <p className="text-sm text-status-interrupted">This Codex has no sign-in with a code (P9 was built with Codex 0.172.0, which has one). Sign in with Codex's own command in a terminal, then come back here.</p>
        : ended && <p className="text-sm text-status-interrupted">{n} sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.</p>}
      {children}
    </div>
  )
}
