// The agents and provider profiles of the P9 a Settings page saves to (ownCall), for the pages that pick or change one.
// The store's runners() follow the open chat, which may be on a linked machine. Loaded with those pages, not at startup.
import * as React from "react"
import { ownCall } from "./phone-chat.mjs"
import type { Runners } from "./settings-core"

// null: still reading; failed: no answer. again reads the profiles once more and answers when they are shown.
export function useOwnRunners() {
  const [agents, setAgents] = React.useState<Runners["agents"]>([])
  const [profiles, setProfiles] = React.useState<Runners["profiles"] | null>(null)
  const [failed, setFailed] = React.useState(false)
  const again = React.useCallback(async () => {
    const r: any = await ownCall("profiles").catch(() => null), ok = r?.status === 200 && Array.isArray(r.body?.profiles)
    setFailed(!ok)
    if (ok) setProfiles(r.body.profiles)
  }, [])
  React.useEffect(() => {
    void again()
    ownCall("agents").then((r: any) => { if (Array.isArray(r?.body?.agents)) setAgents(r.body.agents.map((a: any) => ({ id: a.id, name: a.short || a.name || a.id }))) }, () => {})
  }, [again])
  return { agents, profiles, failed, again }
}
