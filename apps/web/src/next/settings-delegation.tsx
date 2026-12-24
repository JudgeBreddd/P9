// Settings > General's Sprints group, a lazy chunk so /next's startup carries none of it. Text only.
import { Row, Section } from "./settings"
import { ownChat } from "./phone-chat.mjs"
import { SPRINTS } from "../delegation.mjs"

export default function Sprints() {
  if (!ownChat()) return null
  return (
    <Section slot="settings-sprints" title="Sprints" info={SPRINTS.info}>
      <p className="py-2 text-xs text-muted-foreground">{SPRINTS.intro}</p>
      {SPRINTS.rows.map(([t, n]) => <Row key={t} title={t} note={n}>{null}</Row>)}
    </Section>
  )
}
