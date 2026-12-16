// Session controls on /next (the old screen's #stopDlg, shell.html and controller.mjs): what closing and stopping do,
// Stop sessions (the daemon's Stop all: every P9-owned agent, script and terminal, verified) and, in a desktop window,
// Persistent: off, quitting P9 runs Stop all first. Opened from the top bar's Stop all and Ctrl K. Lazy-loaded.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { Box } from "./settings"
import { persistentNow, setPersistent } from "./session-mode"

const CHOICES = [
  ["Close Window", "Close this window. Agent sessions and P9 tmux terminals keep running."],
  ["Quit UI", "Exit Event Horizon. Agent sessions and P9 tmux terminals keep running; the Dev editor terminal closes with its editor host."],
  ["Stop Session", "End one agent or terminal. Its history stays available."],
  ["Stop All", "Block new starts, then stop and verify every P9-owned agent, script and tmux terminal."],
]

// stop: the store's Stop all (a live store's; none in sample data, where the button is off).
export default function SessionControls({ open, close, stop }: { open: boolean; close: () => void; stop?: () => void }) {
  const [persistent, setOn] = React.useState(persistentNow)
  const lifecycle = !!(window as { p9?: { lifecycle?: unknown } }).p9?.lifecycle
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent data-slot="session-controls" className="sm:max-w-lg">
        <DialogTitle>Session controls</DialogTitle>
        <DialogDescription>{persistent ? "Persistent is the default. Closing the UI keeps owned work running." : "Dies with app is on. Quitting the UI runs Stop All first."}</DialogDescription>
        <div className="flex flex-col gap-2.5">
          {CHOICES.map(([title, note]) => (
            <div key={title}><div className="text-sm font-medium">{title}</div><div className="text-xs text-muted-foreground">{note}</div></div>
          ))}
        </div>
        {lifecycle && (
          <Box title="Persistent" on={persistent} busy={false} change={(on) => { setPersistent(on); setOn(on) }}
            note="On: closing P9 leaves its chats, scripts and terminals running. Off: they die with the app." />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>Keep running</Button>
          <Button variant="destructive" disabled={!stop} onClick={() => { stop?.(); close() }}>Stop sessions</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
