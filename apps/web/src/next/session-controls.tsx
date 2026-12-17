// Settings → General's Sessions (the old screen's #stopDlg, shell.html and controller.mjs): what closing and stopping do,
// Stop all (the daemon's: every P9-owned agent, script and terminal, verified, after one confirm) and, in a desktop
// window, Persistent: off, quitting P9 runs Stop all first. One chat's session stops from its ⋯ menu in the side bar.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Box } from "./settings"
import { persistentNow, setPersistent } from "./session-mode"

const CHOICES = [
  ["Close Window", "Close this window. Agent sessions and P9 tmux terminals keep running."],
  ["Quit UI", "Exit Event Horizon. Agent sessions and P9 tmux terminals keep running; the Dev editor terminal closes with its editor host."],
  ["Stop session", "End one chat's agent and everything it started, from the chat's ⋯ menu in the side bar. Its history stays available."],
  ["Stop all", "Block new starts, then stop and verify every P9-owned agent, script and tmux terminal."],
]

// stop: the store's Stop all (a live store's; none in sample data or on a phone, where the row is not shown).
// show: opened from Ctrl K's Stop all sessions, so the section scrolls into view.
export default function SessionControls({ stop, show }: { stop?: () => void; show?: boolean }) {
  const [persistent, setOn] = React.useState(persistentNow)
  const [asking, setAsking] = React.useState(false)
  const at = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => { if (show) at.current?.scrollIntoView({ block: "start" }) }, [show])
  const lifecycle = !!(window as { p9?: { lifecycle?: unknown } }).p9?.lifecycle
  return (
    <div ref={at} data-slot="session-controls" className="flex flex-col gap-2.5 py-3">
      <span className="text-xs font-medium text-muted-foreground">Sessions</span>
      <div className="text-sm">{persistent ? "Persistent is the default. Closing the UI keeps owned work running." : "Dies with app is on. Quitting the UI runs Stop all first."}</div>
      {CHOICES.map(([title, note]) => (
        <div key={title}><div className="text-sm font-medium">{title}</div><div className="text-xs text-muted-foreground">{note}</div></div>
      ))}
      {lifecycle && (
        <Box title="Persistent" on={persistent} busy={false} change={(on) => { setPersistent(on); setOn(on) }}
          note="On: closing P9 leaves its chats, scripts and terminals running. Off: they die with the app." />
      )}
      {stop && (asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Stop every agent, script and terminal P9 started?</span>
          <Button variant="outline" size="sm" onClick={() => setAsking(false)}>Keep running</Button>
          <Button variant="destructive" size="sm" onClick={() => { setAsking(false); stop() }}>Stop sessions</Button>
        </div>
      ) : (
        <Button variant="destructive" size="sm" className="self-start" onClick={() => setAsking(true)}>Stop all</Button>
      ))}
    </div>
  )
}
