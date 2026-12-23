// Settings > General's Sprints group, a lazy chunk so /next's startup carries none of it. Text only.
import * as React from "react"
import { Row } from "./settings"
import { ownChat } from "./phone-chat.mjs"
import { SPRINTS } from "../delegation.mjs"

export default function Sprints() {
  if (!ownChat()) return null
  return (
    <div data-slot="settings-sprints" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={SPRINTS.info}>Sprints</span>
      <p className="py-2 text-xs text-muted-foreground">{SPRINTS.intro}</p>
      {SPRINTS.rows.map(([t, n]) => <Row key={t} title={t} note={n}>{null}</Row>)}
    </div>
  )
}
