import { ChevronDownIcon, ServerIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export type ServerOption = {
  id: string
  label: string
  status: "online" | "offline" | "connecting"
  detail?: string
}

export function ServerPicker({
  value,
  options,
  onValueChange,
  className,
}: {
  value: string
  options: ServerOption[]
  onValueChange: (id: string) => void
  className?: string
}) {
  const current = options.find((o) => o.id === value) ?? options[0]
  const dotClass =
    current?.status === "online"
      ? "bg-success"
      : current?.status === "connecting"
        ? "bg-status-interrupted"
        : "bg-destructive"

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot="server-picker"
            className={cn(
              "h-7 gap-2 rounded-lg border-border bg-panel px-2.5 text-[12.5px] font-medium text-foreground hover:border-ring/60 hover:bg-accent",
              className
            )}
          />
        }
      >
        <span className={cn("size-2 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
        <span className="truncate">{current?.label ?? "Local"}</span>
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuLabel className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">
          <ServerIcon className="size-3" />
          Machines
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
          {options.map((opt) => (
            <DropdownMenuRadioItem key={opt.id} value={opt.id} className="gap-2">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  opt.status === "online"
                    ? "bg-success"
                    : opt.status === "connecting"
                      ? "bg-status-interrupted"
                      : "bg-destructive"
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{opt.label}</span>
              {opt.detail && (
                <span className="text-[11px] text-muted-foreground tabular-nums">{opt.detail}</span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
