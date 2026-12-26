// The agents' programs for the Updates popover (updates-popover.tsx) and the sidebar arrow (NextApp), apart so the arrow's
// read on each page load fetches only this, not the popover and Settings.
import { phoneChat } from "./phone-chat.mjs"

// GET /setup/programs: the version here, the newest, and the official commands. error: not-installed, no-version, too-old.
export type Program = { id: string; name: string; version: string | null; latest: string | null; error: string | null; message: string | null; install: string; update: string }
export const chat = (action: string, body: object = {}): Promise<{ status: number; body: any }> => {
  const w = (window as any).p9
  return (w?.chat?.bind(w) ?? phoneChat())(action, body).catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }))
}
const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}
// An update waits: older than P9 needs, or behind the newest.
export const behind = (p: Program) => p.error === "too-old" || (!!p.version && !!p.latest && newer(p.latest, p.version))
// The sidebar's Updates arrow (NextApp): amber while a program is older than P9 needs; gives its name. It does not ask for the newest: npm's
// latest can run ahead of a program's own release channel, and the popover shows that comparison.
export const programsWaiting = (): Promise<string | undefined> => chat("programs", { latest: false }).then((r) => r.status === 200 ? r.body?.programs?.find((p: Program) => p.error === "too-old")?.name : undefined)
