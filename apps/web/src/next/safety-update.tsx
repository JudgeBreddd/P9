import * as React from "react"
import { Button } from "@/components/ui/button"
import { phoneRequest } from "./phone-chat.mjs"

type SafetyState = { keepAsking?: boolean; notice?: boolean }
export async function chatSafety(body?: { keepAsking: boolean } | { notice: false }): Promise<SafetyState> {
  const bridge = (window as any).p9
  try {
    const r = bridge ? await bridge.chat?.("chatSafety", body ?? {}) : await phoneRequest(body ? "POST" : "GET", "/chat-safety", body)
    return r?.status === 200 ? r.body ?? {} : {}
  } catch {
    return {}
  }
}

// Startup loads this small notice without loading Settings or the restart help.
export function SafetyUpdateNote() {
  const [shown, setShown] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => { void chatSafety().then((state) => setShown(state.notice === true)) }, [])
  const choose = async (keep: boolean) => {
    setBusy(true)
    const state = await chatSafety(keep ? { keepAsking: true } : { notice: false })
    setShown(state.notice !== false)
    setBusy(false)
  }
  if (!shown) return null
  return <div role="status" data-slot="safety-update-note" className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b bg-panel px-3 py-1.5 sm:px-4">
    <p className="text-sm">P9 now follows each chat’s mode. Auto can do routine work without asking. File protection still applies to files.</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose(true)}>Keep asking</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void choose(false)}>Dismiss</Button>
    </div>
  </div>
}
