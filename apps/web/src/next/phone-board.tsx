// A phone's Bento tab: the widget board, read-only, as the phone page's (k9-board.mjs phoneBoard). The board's code loads
// the first time the tab opens; the board stops when the tab closes.
import * as React from "react"

import { phoneRequest } from "./phone-chat.mjs"

export function PhoneBento() {
  const pane = React.useRef<HTMLDivElement>(null)
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    let live = true, board: { stop(): void } | null = null
    import("../k9-board.mjs").then((m) => {
      if (live && pane.current) board = m.phoneBoard(pane.current, (path: string) => phoneRequest("GET", path), () => !document.hidden)
    }, (e) => { console.error("the board did not load", e); if (live) setFailed(true) })
    return () => { live = false; board?.stop() }
  }, [])
  return (
    <div data-slot="phone-bento" className="min-h-0">
      {failed && <p className="text-sm text-muted-foreground">The widget board did not load. Open Bento again to try again.</p>}
      <div ref={pane} />
    </div>
  )
}
