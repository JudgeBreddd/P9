import * as React from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { PING_NOTE } from "../helpers.mjs"
import { WHATS_NEW } from "../whats-new.mjs"
import { Box } from "./settings-core"

// What's new, once after an update: loaded only then, with its list, out of what every start parses. The list shows only
// when it is this version's.
export default function WhatsNew({ news, openLink, close }: {
  news: { version: string; from: string | null; link: string; ping?: boolean }
  openLink: (href: string) => void
  close: () => void
}) {
  const [ping, setPing] = React.useState(true) // asked once here, ticked: closing keeps it on
  const changes = WHATS_NEW.version === news.version ? WHATS_NEW.changes : []
  return <Dialog open onOpenChange={(open) => { if (!open) close() }}>
    <DialogContent data-slot="whats-new" showCloseButton={false} className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-md">
      <DialogTitle>Updated to {news.version}</DialogTitle>
      <DialogDescription render={<div />} className="min-h-0 overflow-y-auto text-sm text-foreground">
        <p>P9 went from {news.from || "an earlier version"} to {news.version}.{changes.length ? " What changed:" : ""}</p>
        {changes.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5">{changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      </DialogDescription>
      {news.ping && <p data-slot="ping-ask" className="text-sm">The usage ping is on. Untick it to turn it off; Settings → Privacy changes it later.{" "}
        <Button variant="link" className="h-auto p-0" onClick={() => openLink("https://github.com/JudgeBreddd/P9/blob/main/SECURITY.md#usage-ping")}>What is sent</Button></p>}
      {news.ping && <Box title="Send a usage ping" on={ping} busy={false} note={PING_NOTE}
        change={(on) => (window as any).p9.ping(on).then((p: { on: boolean }) => setPing(p.on), () => {})} />}
      <DialogFooter>
        <Button variant="outline" onClick={() => openLink(news.link)}>Full list of changes</Button>
        <Button variant="outline" autoFocus onClick={close}>Close</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
