// Settings > Remote Connect on /next: the old screen's Send files group (settings-view.mjs, the data-xfer-limit rows).
// The limits are desktop settings (main's settings.xfer, checked by desktop/xfer.mjs before anything is copied), saved
// through settings.tsx's save like zoom. Loaded with the page, so startup carries none of it.
import * as React from "react"
import { Input } from "@/components/ui/input"
import { Row, settings, save, type SettingsAt } from "./settings"

const p9 = () => (window as any).p9
// files-view.mjs's XFER_SETTINGS (label, unit, most), copied: exporting it from there put an export in the startup code.
// The most of each is desktop/xfer.mjs XFER_LIMITS, which refuses past it whatever is saved.
const LIMITS: Record<string, [string, string, number]> = { fileMiB: ["Largest file to send", "MiB", 65536], files: ["Most files in one send", "files", 200000], sendGiB: ["Most data in one send", "GiB", 1024] }

function SendFiles({ at }: { at?: SettingsAt | null }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  const xfer = s?.xfer as Record<string, number> | undefined
  // Settings opened from a send's limit: that limit's box, focused once the page has drawn it.
  React.useEffect(() => { if (at && xfer) { const el = document.getElementById(at.id); el?.scrollIntoView({ block: "center" }); el?.focus() } }, [at, !!xfer])
  if (!p9()?.xferPlan || !xfer) return null
  // A typed value counts once it is left or Enter is pressed (the old screen's change event); out of range goes to the
  // nearest limit, and what is not a number puts the saved value back.
  const commit = (k: string, el: HTMLInputElement) => {
    const n = Math.round(Number(el.value))
    if (!el.value.trim() || !Number.isFinite(n)) { el.value = String(xfer[k]); return }
    const v = Math.min(LIMITS[k][2], Math.max(1, n))
    el.value = String(v)
    if (v !== xfer[k]) save({ xfer: { ...xfer, [k]: v } })
  }
  return (
    <div data-slot="settings-send-files" className="flex flex-col">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground"
        title="Limits on one Send files to remote (the files panel's button): a send past one is refused before anything is copied, and the refusal names the limit.">Send files</span>
      {Object.entries(LIMITS).map(([k, [label, unit, max]]) => (
        <Row key={k} title={label} note={`${unit}, 1 to ${max.toLocaleString()}`}>
          <Input id={"xfer-" + k} aria-label={label} type="number" min={1} max={max} step={1} className="w-36" key={xfer[k]} defaultValue={xfer[k]}
            onBlur={(e) => commit(k, e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") commit(k, e.currentTarget) }} />
        </Row>
      ))}
    </div>
  )
}

export default function RemotePage({ at }: { at?: SettingsAt | null }) {
  if (!p9()?.xferPlan) return <p className="py-2 text-xs text-muted-foreground">Nothing to set here in this window.</p>
  return <div className="flex flex-col"><SendFiles at={at} /></div>
}
