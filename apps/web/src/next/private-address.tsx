// Settings > Your machines: this machine's private https address, the way in for the phone and linked machines. One switch,
// and under it the one step P9 cannot do itself, only when it is missing (apps/server/address.mjs names it).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Box } from "./settings-core"

type Address = { on: boolean; origin: string | null; by: "flags" | "p9" | "hand" | null; error?: string; temporary?: boolean; command?: string; link?: string; left?: string }

const p9 = () => (window as { p9?: { chat?: (action: string, body?: unknown) => Promise<{ status: number; body?: any }>; openLink?: (href: string) => Promise<unknown>; server?: () => Promise<{ host?: string } | null> } }).p9

// What is missing, in words; the button that opens its page; and the press that tries again.
const STEPS: Record<string, { text: string; open?: string; again?: string }> = {
  "no-tailscale": { text: "This machine needs Tailscale for a private address. Install it and sign in.", open: "Get Tailscale" },
  "tailscale-off": { text: "Tailscale isn't running or signed in on this machine. Start it and sign in." },
  "no-certificates": { text: "HTTPS certificates are off for your tailnet. Turn on HTTPS Certificates, near the bottom of Tailscale's DNS page.", open: "Open Tailscale's DNS page" },
  "no-operator": { text: "Tailscale takes this change only from an admin until you allow your account. Run this once in a terminal on this machine:" },
  "serve-denied": { text: "Tailscale refused the change: this account isn't allowed to change it on this machine." },
  "no-port": { text: "Other programs on this machine use every https port P9 tries (443, 8443, 9443 and 10443). Free one." },
  "serve-failed": { text: "Tailscale did not turn the address on.", again: "Try again" },
  "entry-gone": { text: "Tailscale no longer has this address, so nothing can reach it.", again: "Turn on again" },
  "renamed": { text: "This machine's name in Tailscale changed, so the old address no longer works.", again: "Turn on again" },
  "not-reopened": { text: "It was on, but is not open now.", again: "Turn on again" },
}

export function PrivateAddress({ turned }: { turned?: () => void }) {
  const [now, setNow] = React.useState<Address | null>(null)
  const [busy, setBusy] = React.useState<"" | "on" | "off">("")
  const [note, setNote] = React.useState("")
  const [copied, setCopied] = React.useState("")
  // The window may show the P9 on another machine: these words then name it, not the computer in front of the user.
  const [where, setWhere] = React.useState("")
  const said = (words: string) => (where ? words.replace(/this machine/gi, () => where) : words)
  const ask = async (address: boolean | null) => {
    setBusy(address === null ? "" : address ? "on" : "off")
    setNote("")
    const r = await Promise.resolve(p9()?.chat?.("machineLink", { address })).catch(() => null)
    setBusy("")
    if (typeof r?.body?.on === "boolean") { setNow(r.body as Address); if (address !== null) turned?.() }
    else if (address !== null) setNote("P9 did not answer, so nothing here may have changed. Try again in a moment.")
  }
  React.useEffect(() => {
    void ask(null)
    p9()?.server?.().then((x) => setWhere(x?.host ?? ""), () => {})
  }, [])
  // An older P9 on this machine has no such switch.
  if (!now) return null

  const step = now.error ? STEPS[now.error] ?? STEPS["serve-failed"] : null
  const command = now.command ?? now.left
  const text = busy === "on" ? "Turning on…" : busy === "off" ? "Turning off…"
    : !now.on ? "Off: your phone and linked machines can't reach this machine."
    : now.by === "flags" ? `${now.origin} · Set up by hand when P9 starts, so P9 leaves it as it is.`
    : `${now.origin} · Your phone and linked machines reach this machine here.` + (now.temporary ? " P9 on this machine is on Temporary, so the address stops with it. Always on keeps it." : "")
  return (
    <div data-slot="private-address" data-on={now.on} className="flex flex-col">
      <Box title="Private https address" note={said(text)} on={busy ? busy === "on" : now.on} busy={!!busy || now.by === "flags"} change={(v) => void ask(v)} />
      {!busy && (step || now.left) && (
        <div data-slot="private-address-step" data-step={now.error ?? "left"} role="status" className="mb-2 flex flex-col gap-2 rounded-lg border border-border p-3 text-xs">
          <p>{step ? said(step.text) : "It is off, but Tailscale still lists the address. This command takes it out:"}</p>
          {command && (
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 font-mono break-all">{command}</code>
              <Button size="sm" variant="outline" aria-label="Copy the command" onClick={() => void navigator.clipboard?.writeText(command).then(() => setCopied(command), () => {})}>{copied === command ? "Copied" : "Copy"}</Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {step?.open && now.link && <Button size="sm" onClick={() => void p9()?.openLink?.(now.link!).catch(() => setNote("The page did not open: " + now.link))}>{step.open}</Button>}
            <Button size="sm" variant="outline" onClick={() => void ask(step ? true : null)}>{step?.again ?? "Check again"}</Button>
            {now.error === "not-reopened" && <Button size="sm" variant="outline" onClick={() => void ask(false)}>Leave it off</Button>}
          </div>
        </div>
      )}
      {note && <p role="alert" className="py-1.5 text-xs text-destructive">{note}</p>}
    </div>
  )
}
