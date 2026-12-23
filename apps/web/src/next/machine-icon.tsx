// Mono machine icon (default by kind, or picked from the shared icon set); lazy-loaded when 2+ machines or Settings opens.
import { LaptopIcon, MonitorIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { MACHINE_KIND_ICON } from "../../../../packages/protocol/machine.mjs"
import { PROJECT_ICONS } from "./project-icon"

export const MACHINE_ICON_MAP = {
  ...PROJECT_ICONS,
  monitor: MonitorIcon,
  laptop: LaptopIcon,
} as const

export function resolveMachineIcon(icon?: string, kind?: string): keyof typeof MACHINE_ICON_MAP {
  const candidate = icon || (kind && Object.hasOwn(MACHINE_KIND_ICON, kind) ? MACHINE_KIND_ICON[kind as keyof typeof MACHINE_KIND_ICON] : "server")
  return Object.hasOwn(MACHINE_ICON_MAP, candidate) ? (candidate as keyof typeof MACHINE_ICON_MAP) : "server"
}

export function MachineIcon({ icon, kind, label, className }: { icon?: string; kind?: string; label?: string; className?: string }) {
  const key = resolveMachineIcon(icon, kind)
  const Icon = MACHINE_ICON_MAP[key]
  return (
    <span data-slot="machine-icon" data-icon={key} title={label} aria-label={label} role={label ? "img" : undefined} className="inline-flex shrink-0 items-center">
      <Icon aria-hidden="true" className={cn("shrink-0 text-muted-foreground", className)} />
    </span>
  )
}
