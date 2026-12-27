// The setup wizard's opener on /next:
// what /setup said last, the bell's Set up row, the one open on the first start, and the dialog that says so in words
// when the wizard's own chunk (setup-steps.tsx) could not load. Kept small: the screens load on first use.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
// setupDone and STEP_NAMES are kept here, out of setup-steps.tsx, so the startup code stays in the next-bundle budget.
// pick: an agent installed or signed in; off Linux tmux is null and counts as done.
export function setupDone(s: any): Record<string, boolean> { return { workspace: s.writable, pick: !!(s.claudeCli || s.codexCli || s.agyCli || s.claude || s.codex || s.agy), agents: !!(s.claude || s.codex || s.agy), mission: (!s.settingsPresent && !s.found?.registry && !s.found?.waiting) || s.settings && s.agentsFile !== false && s.registryFile !== false && !(s.agentsFile === null && s.registryFile === null && (s.found?.registry || s.found?.waiting)), terminal: s.tmux !== false }; }
export const STEP_NAMES: Record<string, string> = { workspace: 'workspace folder', agents: 'agent sign-in', mission: 'Bento files', terminal: 'terminal' };

export type Setup = Record<string, any> | null
const p9 = () => (window as any).p9
let setup: Setup = null, open = false, opened = false, startAt: string | null = null, expired: string | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((fn) => fn())
const subscribe = (fn: () => void) => { listeners.add(fn); return () => void listeners.delete(fn) }

// The checks the wizard counts on this computer: the pick and Mission's files are left out, as the old card leaves them,
// and the terminal off Linux (tmux null).
export const rowsOf = (s: NonNullable<Setup>) => {
  const d = setupDone(s) as Record<string, boolean>
  return Object.keys(STEP_NAMES).filter((k) => k !== "mission" && (k !== "terminal" || s.tmux !== null)).map((k) => ({ k, name: (STEP_NAMES as Record<string, string>)[k], done: !!d[k] }))
}
const failing = (s: Setup) => !!s && rowsOf(s).some((r) => !r.done)

// /setup through the chat bridge; null when the daemon does not answer, or this window runs on a remote that does not.
export async function loadSetup(): Promise<Setup> {
  if (!p9()?.chat) return null
  const st = await p9().getStatus?.().catch(() => null)
  if (st?.mode === "server" && st.status !== "ok") return null
  const r = await p9().chat("setup", {}).catch(() => null)
  return r?.status === 200 ? r.body : null
}
export const setupStore = {
  get: () => setup,
  set: (s: Setup) => { setup = s; tell() },
  isOpen: () => open,
  // The step an opener asked for (Sign in under a not-signed-in error: agents), else null: the first that fails.
  startAt: () => startAt,
  // The agent a chat said is not signed in: its login file may still be there (an expired login reads as signed in), so
  // the wizard shows it as Sign-in expired, with Sign in and the terminal row, until a sign-in there ends well (clearExpired).
  expired: () => expired,
  subscribe,
}
export const openSetup = (step?: string, agent?: string) => { startAt = typeof step === "string" ? step : null; expired = typeof agent === "string" ? agent : null; open = opened = true; tell() }
// A sign-in started in the wizard ended well, or its terminal sign-in closed: the agent no longer reads as expired.
export const clearExpired = () => { expired = null; tell() }
export const closeSetup = () => { open = false; tell(); void checkSetup() }
export const checkSetup = async () => setupStore.set(await loadSetup())

// The Set up row: there while a check fails, skipped or not (Skip only stops the wizard opening itself).
export function useSetupRow() {
  const s = React.useSyncExternalStore(subscribe, setupStore.get)
  if (!failing(s)) return null
  const rows = rowsOf(s!), left = rows.filter((r) => !r.done)
  return { title: `Set up · ${rows.length - left.length} of ${rows.length} done`, sub: left.map((r) => r.name).join(" · ") }
}

const skipped = () => { try { return localStorage.getItem("p9-welcome-skipped") === "1" } catch { return false } }
export const skipSetup = () => { try { localStorage.setItem("p9-welcome-skipped", "1") } catch { /* private window */ } }
// The first start (the same mark the old screen keeps, so a computer already set up there is not asked again): the
// wizard opens itself while a check fails and setup was not skipped; with none failing, the desktop app shows the folder
// once ("start"). Every start asks /setup until it answers (P9's service can still be starting), for the bell's row too,
// and only an answer sets the mark.
export async function firstStart() {
  if (!p9()?.chat) return
  for (let wait = 1000; ; wait = Math.min(wait * 2, 5000)) {
    await checkSetup()
    if (setup) break
    await new Promise((r) => setTimeout(r, wait))
  }
  let walked = true
  if (p9().firstRun !== false) try { walked = !!localStorage.getItem("p9-walked"); localStorage.setItem("p9-walked", "1") } catch { /* private window */ }
  if (walked || opened || skipped()) return // opened: by hand while this waited, closed again or not
  if (failing(setup)) openSetup()
  else if (p9().workspaceChange && (await p9().getStatus?.().catch(() => null))?.mode !== "server") openSetup("start")
}

const Wizard = () => import("./setup-steps")
type WizardMod = Awaited<ReturnType<typeof Wizard>>
// Mounted once by the page: the wizard while open, loaded on its first open. A failed load (P9 updated under this window,
// so the file it asks for is gone) says so with Reload and Try again; the next open tries again too.
export function SetupHost() {
  const shown = React.useSyncExternalStore(subscribe, setupStore.isOpen)
  const [mod, setMod] = React.useState<WizardMod | null>(null)
  const [failed, setFailed] = React.useState(false)
  const load = React.useCallback(() => { setFailed(false); Wizard().then(setMod, () => setFailed(true)) }, [])
  React.useEffect(() => { if (shown && !mod) load() }, [shown, mod, load])
  if (mod) return <mod.SetupWizard open={shown} close={closeSetup} />
  return (
    <Dialog open={shown && failed} onOpenChange={(o) => { if (!o) closeSetup() }}>
      <DialogContent data-slot="setup-missing" className="sm:max-w-md">
        <DialogTitle>Setup</DialogTitle>
        <DialogDescription>The setup wizard could not load. P9 may have been updated: reload the window, or try again.</DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => location.reload()}>Reload</Button>
          <Button onClick={load}>Try again</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
