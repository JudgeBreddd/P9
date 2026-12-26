// Settings > Alerts: turning them on for this device, its three switches and a test (alerts.ts does the work).
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Box, Row } from "./settings"
import { able, alerts, NOT_HERE, SAID_NO, SHOWN_BY, take, turnOff, turnOn, why } from "./alerts"
import { phoneRequest } from "./phone-chat.mjs"

const SWITCHES: ["needs" | "asks" | "finished", string, string][] = [
  ["needs", "A chat needs you", "An approval or a question that stops it."],
  ["asks", "A new Ask", "The agent keeps working while it waits for your answer."],
  ["finished", "A chat finished or failed", "Never for a worker chat."],
]

export default function AlertsPage() {
  const s = React.useSyncExternalStore(alerts.subscribe, alerts.get)
  const [busy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState<{ txt: string; bad: boolean } | null>(null)
  const [failed, setFailed] = React.useState(false)
  const read = React.useCallback(() => { setFailed(false); void phoneRequest("GET", "/push").then((r) => setFailed(take(r).status !== 200)) }, [])
  React.useEffect(read, [read])
  const run = (job: Promise<string | null>, done?: string) => {
    setBusy(true); setSaid(null)
    void job.then((bad) => setSaid(bad ? { txt: bad, bad: true } : done ? { txt: done, bad: false } : null)).finally(() => setBusy(false))
  }
  if (!s) return failed
    ? <Row title="Alerts" note="P9 did not answer." bad><Button variant="outline" size="sm" onClick={read}>Try again</Button></Row>
    : <p className="py-2 text-sm text-muted-foreground">Loading…</p>
  const denied = able() && Notification.permission === "denied"
  const on = s.on && able() && !denied
  return (
    <div data-slot="settings-alerts" className="flex flex-col divide-y divide-border">
      <Row title="Alerts on this device" note={!able() ? NOT_HERE : denied ? SAID_NO : on ? "On, even with P9 closed. Choose below which ones you get. This screen only." : "Off. Turned on, this device shows a notification when a chat needs you, even with P9 closed. This screen only."}>
        {able() && !denied && <Button variant={on ? "outline" : "default"} size="sm" disabled={busy} onClick={() => run(on ? turnOff() : turnOn())}>{on ? "Turn off" : "Turn on alerts"}</Button>}
      </Row>
      {on && SWITCHES.map(([k, title, note]) => (
        <Box key={k} title={title} note={note} on={s[k]} busy={busy}
          change={(v) => run(phoneRequest("POST", "/push/save", { [k]: v }).then((r) => (take(r).status === 200 ? null : why(r))))} />
      ))}
      {on && <Row title="Test" note="Sends one alert to this device now.">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => run(phoneRequest("POST", "/push/test", {}).then((r) => (r.status === 200 ? null : why(r))), "Sent. It should show in a few seconds.")}>Send a test alert</Button>
      </Row>}
      {on && <Row title="Sound, banners and Lock Screen" note={SHOWN_BY} />}
      {said && !denied && <p role={said.bad ? "alert" : "status"} className={said.bad ? "py-2 text-xs text-destructive" : "py-2 text-xs text-muted-foreground"}>{said.txt}</p>}
      <p className="py-3 text-xs text-muted-foreground">
        An alert waits 10 seconds, and is not sent if you answer or open the chat first. It holds the chat's title and what it needs,
        never replies, commands or file names. It is encrypted, so only this device can read it; the push company (Apple, Google or
        Mozilla) sees that something was sent, and when. Alerts come from the P9 you opened here, not from its linked machines. On a computer, the browser must be running.
      </p>
    </div>
  )
}
