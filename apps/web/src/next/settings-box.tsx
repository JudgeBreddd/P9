// A setting with a checkbox. Not in settings-core.tsx: the first load has that file, and would carry the checkbox too.
import { Checkbox } from "@/components/ui/checkbox"

export function Box({ title, note, on, busy, change }: { title: string; note: string; on: boolean; busy: boolean; change: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-3 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{note}</span>
      </span>
      <Checkbox aria-label={title} checked={on} disabled={busy} onCheckedChange={(v) => change(!!v)} />
    </label>
  )
}
